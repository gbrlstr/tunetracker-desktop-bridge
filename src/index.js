'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const UI_PORT = Number(process.env.BRIDGE_UI_PORT || 41920);
const DEFAULT_API_URL =
  process.env.TUNETRACKER_API_URL || 'http://127.0.0.1:3001/api/v1';
const VALID_SOURCES = ['Spotify', 'YouTube Music', 'YouTube'];

function sanitizeAllowedSources(input) {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(input.map((s) => String(s).trim()));
  return VALID_SOURCES.filter((s) => allowed.has(s));
}

const CONFIG_DIR = path.join(
  process.env.APPDATA || path.join(os.homedir(), '.config'),
  'TuneTrackerBridge',
);
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      const savedSources = sanitizeAllowedSources(parsed.allowedSources);
      return {
        apiUrl: process.env.TUNETRACKER_API_URL || parsed.apiUrl || DEFAULT_API_URL,
        bridgeToken: parsed.bridgeToken || null,
        deviceId: parsed.deviceId || null,
        userName: parsed.userName || null,
        allowedSources: savedSources.length > 0 ? savedSources : [...VALID_SOURCES],
      };
    }
  } catch {
    // Fallback to default config
  }
  return {
    apiUrl: DEFAULT_API_URL,
    bridgeToken: null,
    deviceId: null,
    userName: null,
    allowedSources: [...VALID_SOURCES],
  };
}

function saveConfig(next) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
}

let config = loadConfig();
let currentTrack = null;
let pairingState = null; // { code, verifyUrl, pollToken, status, timer }
let lastPushError = null;
let lastPushAt = null;
let smtcProcess = null;
let smtcGeneration = 0;
let heartbeatTimer = null;

function openBrowser(url) {
  try {
    spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } catch {
    console.log(`Abra manualmente: ${url}`);
  }
}

async function apiRequest(endpoint, { method = 'GET', body, headers = {} } = {}) {
  const url = `${config.apiUrl.replace(/\/$/, '')}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    const err = new Error(json?.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function pushTrack(track, isHeartbeat = false) {
  if (!config.bridgeToken) return;

  try {
    const payload = isHeartbeat
      ? {
          heartbeat: true,
          source: currentTrack?.source || undefined,
        }
      : {
          music_name: track.music_name,
          artist_name: track.artist_name,
          event_type: track.event_type,
          source: track.source,
          image_url: track.image_url || undefined,
          progress_ms: track.progress_ms ?? undefined,
          duration_ms: track.duration_ms ?? undefined,
        };

    await apiRequest('/desktop-bridge/nowplaying', {
      method: 'POST',
      headers: { 'x-bridge-token': config.bridgeToken },
      body: payload,
    });

    lastPushError = null;
    lastPushAt = new Date().toISOString();
  } catch (err) {
    lastPushError = err.message;
    console.error(`[Bridge] Push error: ${err.message}`);
    if (err.status === 401) {
      // Dispositivo foi desvinculado no painel
      config = { ...config, bridgeToken: null, deviceId: null, userName: null };
      saveConfig(config);
    }
  }
}

function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (config.bridgeToken) {
      void pushTrack(null, true);
    }
  }, 30_000);
}

function startSmtcReader() {
  if (process.platform !== 'win32') {
    console.warn('[Bridge] Leitor SMTC requer Windows 10/11.');
    return;
  }

  const gen = ++smtcGeneration;
  const scriptPath = path.join(__dirname, 'smtc-reader.ps1');
  const proc = spawn(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        BRIDGE_ALLOWED_SOURCES: config.allowedSources.join(','),
      },
    },
  );
  smtcProcess = proc;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on('line', (line) => {
    if (gen !== smtcGeneration) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const data = JSON.parse(trimmed);
      currentTrack = data;
      console.log(
        `[SMTC] [${data.event_type}] (${data.source}) ${data.artist_name} - ${data.music_name}`,
      );
      if (config.bridgeToken) {
        void pushTrack(data, false);
      }
    } catch {
      // Ignore non-JSON lines
    }
  });

  proc.stderr.on('data', (chunk) => {
    if (gen !== smtcGeneration) return;
    const msg = chunk.toString().trim();
    if (msg) console.error(`[SMTC stderr] ${msg}`);
  });

  proc.on('close', (code) => {
    if (gen !== smtcGeneration) return;
    console.warn(`[SMTC] Reader encerrado (code ${code}). Reiniciando em 5s...`);
    setTimeout(() => {
      if (gen === smtcGeneration) startSmtcReader();
    }, 5000);
  });
}

function restartSmtcReader() {
  const prev = smtcProcess;
  smtcGeneration += 1;
  smtcProcess = null;
  currentTrack = null;
  if (prev) {
    try {
      prev.kill();
    } catch {
      // Ignore kill errors
    }
  }
  startSmtcReader();
}

function stopPairingPoll() {
  if (pairingState?.timer) {
    clearInterval(pairingState.timer);
  }
}

async function beginPairing() {
  stopPairingPoll();
  const data = await apiRequest('/desktop-bridge/pair/start', {
    method: 'POST',
    body: {
      deviceName: os.hostname() || 'Windows PC',
      platform: `Windows ${os.release()}`,
    },
  });

  pairingState = {
    code: data.code,
    verifyUrl: data.verifyUrl,
    pollToken: data.pollToken,
    status: 'pending',
    timer: null,
  };

  openBrowser(data.verifyUrl);

  pairingState.timer = setInterval(async () => {
    if (!pairingState) return;
    try {
      const status = await apiRequest(
        `/desktop-bridge/pair/status/${encodeURIComponent(pairingState.pollToken)}`,
      );
      if (status.status === 'approved' && status.bridgeToken) {
        stopPairingPoll();
        config = {
          ...config,
          bridgeToken: status.bridgeToken,
          deviceId: status.deviceId,
          userName: status.userName,
        };
        saveConfig(config);
        pairingState = null;
        console.log(`[Bridge] Vinculado com sucesso para ${config.userName}!`);
        if (currentTrack) {
          void pushTrack(currentTrack, false);
        } else {
          void pushTrack(null, true);
        }
      } else if (status.status === 'expired') {
        stopPairingPoll();
        pairingState = { ...pairingState, status: 'expired' };
      }
    } catch (err) {
      console.error(`[Bridge] Pair poll error: ${err.message}`);
    }
  }, 2000);

  return {
    code: data.code,
    verifyUrl: data.verifyUrl,
  };
}

function renderHtml() {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>TuneTracker Desktop Bridge</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; font-family: system-ui, -apple-system, sans-serif;
      background: #09090b; color: #f4f4f5;
      min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    .card {
      width: 100%; max-width: 460px; background: #18181b; border: 1px solid #27272a;
      border-radius: 20px; padding: 24px; box-shadow: 0 24px 60px rgba(0,0,0,.5);
    }
    h1 { margin: 0 0 6px; font-size: 20px; }
    .sub { color: #a1a1aa; font-size: 13px; margin: 0 0 18px; }
    .box { background: #09090b; border: 1px solid #27272a; border-radius: 14px; padding: 14px; margin-bottom: 14px; }
    .badge { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 999px; }
    .on { background: rgba(34,197,94,.15); color: #86efac; }
    .off { background: rgba(161,161,170,.15); color: #d4d4d8; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    button {
      width: 100%; padding: 12px 16px; border-radius: 12px; border: 0; cursor: pointer;
      font-weight: 700; font-size: 14px; transition: .15s;
    }
    .primary { background: #22c55e; color: #052e16; }
    .primary:hover { background: #4ade80; }
    .danger { background: rgba(239,68,68,.15); color: #fca5a5; border: 1px solid rgba(239,68,68,.3); }
    .danger:hover { background: rgba(239,68,68,.25); }
    .code { font-family: ui-monospace, monospace; font-size: 28px; font-weight: 800; letter-spacing: .16em; text-align: center; color: #a5b4fc; margin: 8px 0; }
    .track { display: flex; align-items: center; gap: 12px; }
    .cover { width: 52px; height: 52px; border-radius: 10px; object-fit: cover; background: #27272a; flex-shrink: 0; }
    .meta { min-width: 0; flex: 1; }
    .title { font-weight: 700; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .artist { color: #a1a1aa; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .err { color: #fca5a5; font-size: 12px; margin-top: 8px; }
    .small { font-size: 11px; color: #71717a; margin-top: 10px; word-break: break-all; }
    .sources-title { font-size: 12px; font-weight: 700; color: #e4e4e7; margin-bottom: 8px; }
    .sources { display: flex; flex-direction: column; gap: 6px; }
    .source-item { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #d4d4d8; cursor: pointer; }
    .source-item input { accent-color: #22c55e; width: 15px; height: 15px; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>TuneTracker Desktop Bridge</h1>
    <p class="sub">Captura música do Windows (SMTC) sem usar API do Spotify.</p>
    <div id="app">Carregando...</div>
  </div>
  <script>
    function esc(v) {
      return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }
    async function refresh() {
      const el = document.getElementById('app');
      try {
        const res = await fetch('/api/state');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const s = await res.json();

        let html = '';
        if (s.linked) {
          html += '<div class="box"><div class="badge on"><span class="dot"></span>Vinculado: ' + esc(s.userName || 'Conta') + '</div>';
          if (s.lastPushAt) html += '<div class="small">Último envio: ' + esc(new Date(s.lastPushAt).toLocaleTimeString()) + '</div>';
          if (s.lastPushError) html += '<div class="err">Erro: ' + esc(s.lastPushError) + '</div>';
          html += '</div>';
        } else {
          html += '<div class="box"><div class="badge off"><span class="dot"></span>Não vinculado</div></div>';
        }

        if (s.pairing) {
          html += '<div class="box"><div style="font-size:12px;color:#a1a1aa;text-align:center">Confirme este código no navegador:</div>';
          html += '<div class="code">' + esc(s.pairing.code) + '</div>';
          html += '<div style="font-size:12px;text-align:center;color:#d4d4d8">' + (s.pairing.status === 'expired' ? 'Código expirado. Gere outro.' : 'Aguardando aprovação...') + '</div></div>';
        }

        if (s.track) {
          html += '<div class="box"><div class="track">';
          if (s.track.image_url && String(s.track.image_url).startsWith('data:image/')) html += '<img class="cover" src="' + esc(s.track.image_url) + '" />';
          else html += '<div class="cover"></div>';
          html += '<div class="meta"><div class="title">' + esc(s.track.music_name || 'Sem título') + '</div>';
          html += '<div class="artist">' + esc(s.track.artist_name || '') + ' • ' + esc(s.track.source || '') + ' (' + esc(s.track.event_type) + ')</div></div></div></div>';
        } else {
          html += '<div class="box" style="font-size:13px;color:#a1a1aa">Nenhuma música permitida detectada.</div>';
        }

        const allSources = ['Spotify', 'YouTube Music', 'YouTube'];
        const active = Array.isArray(s.allowedSources) ? s.allowedSources : allSources;
        html += '<div class="box"><div class="sources-title">Fontes permitidas (ordem de prioridade)</div><div class="sources">';
        for (let i = 0; i < allSources.length; i++) {
          const name = allSources[i];
          const checked = active.indexOf(name) >= 0 ? ' checked' : '';
          html += '<label class="source-item"><input type="checkbox" class="src-chk" value="' + esc(name) + '"' + checked + ' onchange="toggleSource(this)" />' + (i + 1) + '. ' + esc(name) + '</label>';
        }
        html += '</div><div class="small" style="margin-top:8px">Lives (ex: Twitch) e outras abas são filtradas automaticamente.</div></div>';

        if (s.linked) {
          html += '<button class="danger" onclick="unlink()">Desvincular computador</button>';
        } else {
          html += '<button class="primary" onclick="link()">Vincular com TuneTracker</button>';
        }

        html += '<div class="small">API: ' + esc(s.apiUrl) + '</div>';
        el.innerHTML = html;
      } catch (err) {
        el.innerHTML = '<div class="box"><div class="err">Erro ao carregar estado: ' + esc(err && err.message ? err.message : err) + '</div></div>';
      }
    }

    async function toggleSource(checkbox) {
      const checks = Array.from(document.querySelectorAll('.src-chk'));
      const selected = checks.filter((c) => c.checked).map((c) => c.value);
      if (selected.length === 0) {
        checkbox.checked = true;
        alert('Mantenha pelo menos uma fonte selecionada.');
        return;
      }
      const res = await fetch('/api/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowedSources: selected }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        alert(d.error || 'Erro ao atualizar fontes');
      }
      refresh();
    }

    async function link() {
      const res = await fetch('/api/link', { method: 'POST' });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        alert(d.error || 'Erro ao iniciar vínculo');
      }
      refresh();
    }

    async function unlink() {
      await fetch('/api/unlink', { method: 'POST' });
      refresh();
    }

    refresh();
    setInterval(refresh, 2000);
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${UI_PORT}`);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderHtml());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        apiUrl: config.apiUrl,
        linked: Boolean(config.bridgeToken),
        userName: config.userName,
        deviceId: config.deviceId,
        track: currentTrack,
        pairing: pairingState
          ? {
              code: pairingState.code,
              verifyUrl: pairingState.verifyUrl,
              status: pairingState.status,
            }
          : null,
        lastPushAt,
        lastPushError,
        allowedSources: config.allowedSources,
      }),
    );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/sources') {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? JSON.parse(rawBody) : {};
      const nextSources = sanitizeAllowedSources(body.allowedSources);
      if (nextSources.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Selecione pelo menos uma fonte válida.' }));
        return;
      }
      config = { ...config, allowedSources: nextSources };
      saveConfig(config);
      restartSmtcReader();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, allowedSources: config.allowedSources }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/link') {
    try {
      const data = await beginPairing();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/unlink') {
    stopPairingPoll();
    pairingState = null;
    config = { ...config, bridgeToken: null, deviceId: null, userName: null };
    saveConfig(config);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(UI_PORT, '127.0.0.1', () => {
  const uiUrl = `http://127.0.0.1:${UI_PORT}`;
  console.log('===============================================');
  console.log(`TuneTracker Desktop Bridge rodando em ${uiUrl}`);
  console.log(`API alvo: ${config.apiUrl}`);
  console.log('===============================================');
  startHeartbeat();
  startSmtcReader();
  openBrowser(uiUrl);
});

process.on('SIGINT', () => {
  if (smtcProcess) smtcProcess.kill();
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  stopPairingPoll();
  process.exit(0);
});
