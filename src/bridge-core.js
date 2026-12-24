'use strict';

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const DEFAULT_API_URL =
  process.env.TUNETRACKER_API_URL || 'http://127.0.0.1:3001/api/v1';
const VALID_SOURCES = ['Spotify', 'YouTube Music', 'YouTube'];

const CONFIG_DIR = path.join(
  process.env.APPDATA || path.join(os.homedir(), '.config'),
  'TuneTrackerBridge',
);
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

function sanitizeAllowedSources(input) {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(input.map((s) => String(s).trim()));
  return VALID_SOURCES.filter((s) => allowed.has(s));
}

function normalizeApiUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('A URL da API deve começar com http:// ou https://');
  }
  return trimmed;
}

function resolveSmtcScriptPath() {
  const packagedPath = path.join(process.resourcesPath || '', 'smtc-reader.ps1');
  if (process.resourcesPath && fs.existsSync(packagedPath)) {
    return packagedPath;
  }
  return path.join(__dirname, 'smtc-reader.ps1');
}

class BridgeCore extends EventEmitter {
  constructor(options = {}) {
    super();
    this.openExternal = options.openExternal || null;
    this.defaultApiUrl = options.defaultApiUrl || DEFAULT_API_URL;
    this.encryptSecret = options.encryptSecret || null;
    this.decryptSecret = options.decryptSecret || null;
    this.config = this.loadConfig();
    this.currentTrack = null;
    this.pairingState = null; // { code, verifyUrl, pollToken, status, timer }
    this.lastPushError = null;
    this.lastPushAt = null;
    this.smtcProcess = null;
    this.smtcGeneration = 0;
    this.heartbeatTimer = null;
    this.stopped = false;
  }

  loadConfig() {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        const savedSources = sanitizeAllowedSources(parsed.allowedSources);
        let bridgeToken = null;
        if (parsed.bridgeTokenEnc && this.decryptSecret) {
          try {
            bridgeToken = this.decryptSecret(parsed.bridgeTokenEnc) || null;
          } catch {
            bridgeToken = null;
          }
        } else if (parsed.bridgeToken) {
          bridgeToken = parsed.bridgeToken;
        }
        return {
          apiUrl:
            process.env.TUNETRACKER_API_URL ||
            parsed.apiUrl ||
            this.defaultApiUrl,
          bridgeToken,
          deviceId: parsed.deviceId || null,
          userName: parsed.userName || null,
          allowedSources:
            savedSources.length > 0 ? savedSources : [...VALID_SOURCES],
        };
      }
    } catch {
      // Fallback to default config
    }
    return {
      apiUrl: this.defaultApiUrl,
      bridgeToken: null,
      deviceId: null,
      userName: null,
      allowedSources: [...VALID_SOURCES],
    };
  }

  saveConfig() {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const toPersist = {
      apiUrl: this.config.apiUrl,
      deviceId: this.config.deviceId,
      userName: this.config.userName,
      allowedSources: this.config.allowedSources,
    };
    if (this.config.bridgeToken) {
      if (this.encryptSecret) {
        try {
          toPersist.bridgeTokenEnc = this.encryptSecret(this.config.bridgeToken);
        } catch {
          toPersist.bridgeToken = this.config.bridgeToken;
        }
      } else {
        toPersist.bridgeToken = this.config.bridgeToken;
      }
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(toPersist, null, 2), 'utf8');
  }

  emitState() {
    this.emit('state', this.getState());
  }

  getState() {
    return {
      apiUrl: this.config.apiUrl,
      linked: Boolean(this.config.bridgeToken),
      userName: this.config.userName,
      deviceId: this.config.deviceId,
      track: this.currentTrack,
      pairing: this.pairingState
        ? {
            code: this.pairingState.code,
            verifyUrl: this.pairingState.verifyUrl,
            status: this.pairingState.status,
          }
        : null,
      lastPushAt: this.lastPushAt,
      lastPushError: this.lastPushError,
      allowedSources: [...this.config.allowedSources],
      validSources: [...VALID_SOURCES],
    };
  }

  start() {
    this.stopped = false;
    this.startHeartbeat();
    this.startSmtcReader();
    this.emitState();
  }

  stop() {
    this.stopped = true;
    this.smtcGeneration += 1;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.stopPairingPoll();
    if (this.smtcProcess) {
      try {
        this.smtcProcess.kill();
      } catch {
        // Ignore kill errors
      }
      this.smtcProcess = null;
    }
  }

  async apiRequest(endpoint, { method = 'GET', body, headers = {} } = {}) {
    const url = `${this.config.apiUrl.replace(/\/$/, '')}${endpoint}`;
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

  async pushTrack(track, isHeartbeat = false) {
    if (!this.config.bridgeToken) return;

    try {
      const payload = isHeartbeat
        ? {
            heartbeat: true,
            source: this.currentTrack?.source || undefined,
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

      await this.apiRequest('/desktop-bridge/nowplaying', {
        method: 'POST',
        headers: { 'x-bridge-token': this.config.bridgeToken },
        body: payload,
      });

      this.lastPushError = null;
      this.lastPushAt = new Date().toISOString();
      this.emitState();
    } catch (err) {
      this.lastPushError = err.message;
      console.error(`[Bridge] Push error: ${err.message}`);
      if (err.status === 401) {
        this.config = {
          ...this.config,
          bridgeToken: null,
          deviceId: null,
          userName: null,
        };
        this.saveConfig();
      }
      this.emitState();
    }
  }

  startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.config.bridgeToken) {
        void this.pushTrack(null, true);
      }
    }, 30_000);
  }

  startSmtcReader() {
    if (this.stopped) return;
    if (process.platform !== 'win32') {
      console.warn('[Bridge] Leitor SMTC requer Windows 10/11.');
      return;
    }

    const gen = ++this.smtcGeneration;
    const scriptPath = resolveSmtcScriptPath();
    const proc = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          BRIDGE_ALLOWED_SOURCES: this.config.allowedSources.join(','),
        },
      },
    );
    this.smtcProcess = proc;

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      if (gen !== this.smtcGeneration) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const data = JSON.parse(trimmed);
        this.currentTrack = data;
        console.log(
          `[SMTC] [${data.event_type}] (${data.source}) ${data.artist_name} - ${data.music_name}`,
        );
        this.emitState();
        if (this.config.bridgeToken) {
          void this.pushTrack(data, false);
        }
      } catch {
        // Ignore non-JSON lines
      }
    });

    proc.stderr.on('data', (chunk) => {
      if (gen !== this.smtcGeneration) return;
      const msg = chunk.toString().trim();
      if (msg) console.error(`[SMTC stderr] ${msg}`);
    });

    proc.on('close', (code) => {
      if (gen !== this.smtcGeneration || this.stopped) return;
      console.warn(`[SMTC] Reader encerrado (code ${code}). Reiniciando em 5s...`);
      setTimeout(() => {
        if (gen === this.smtcGeneration && !this.stopped) {
          this.startSmtcReader();
        }
      }, 5000);
    });
  }

  restartSmtcReader() {
    const prev = this.smtcProcess;
    this.smtcGeneration += 1;
    this.smtcProcess = null;
    this.currentTrack = null;
    if (prev) {
      try {
        prev.kill();
      } catch {
        // Ignore kill errors
      }
    }
    this.emitState();
    this.startSmtcReader();
  }

  stopPairingPoll() {
    if (this.pairingState?.timer) {
      clearInterval(this.pairingState.timer);
      this.pairingState.timer = null;
    }
  }

  openUrl(url) {
    if (this.openExternal) {
      this.openExternal(url);
      return;
    }
    try {
      spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } catch {
      console.log(`Abra manualmente: ${url}`);
    }
  }

  async beginPairing() {
    this.stopPairingPoll();
    const data = await this.apiRequest('/desktop-bridge/pair/start', {
      method: 'POST',
      body: {
        deviceName: os.hostname() || 'Windows PC',
        platform: `Windows ${os.release()}`,
      },
    });

    this.pairingState = {
      code: data.code,
      verifyUrl: data.verifyUrl,
      pollToken: data.pollToken,
      status: 'pending',
      timer: null,
    };
    this.emitState();

    this.openUrl(data.verifyUrl);

    this.pairingState.timer = setInterval(async () => {
      if (!this.pairingState) return;
      try {
        const status = await this.apiRequest(
          `/desktop-bridge/pair/status/${encodeURIComponent(this.pairingState.pollToken)}`,
        );
        if (status.status === 'approved' && status.bridgeToken) {
          this.stopPairingPoll();
          this.config = {
            ...this.config,
            bridgeToken: status.bridgeToken,
            deviceId: status.deviceId,
            userName: status.userName,
          };
          this.saveConfig();
          this.pairingState = null;
          this.lastPushError = null;
          this.emitState();
          console.log(`[Bridge] Vinculado com sucesso para ${this.config.userName}!`);
          if (this.currentTrack) {
            void this.pushTrack(this.currentTrack, false);
          } else {
            void this.pushTrack(null, true);
          }
        } else if (status.status === 'expired') {
          this.stopPairingPoll();
          this.pairingState = { ...this.pairingState, status: 'expired' };
          this.emitState();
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

  unlink() {
    this.stopPairingPoll();
    this.pairingState = null;
    this.lastPushError = null;
    this.lastPushAt = null;
    this.config = {
      ...this.config,
      bridgeToken: null,
      deviceId: null,
      userName: null,
    };
    this.saveConfig();
    this.emitState();
    return { success: true };
  }

  setAllowedSources(sources) {
    const nextSources = sanitizeAllowedSources(sources);
    if (nextSources.length === 0) {
      throw new Error('Selecione pelo menos uma fonte válida.');
    }
    this.config = { ...this.config, allowedSources: nextSources };
    this.saveConfig();
    this.restartSmtcReader();
    return { success: true, allowedSources: [...this.config.allowedSources] };
  }

  setApiUrl(rawUrl) {
    const normalized = normalizeApiUrl(rawUrl);
    this.config = { ...this.config, apiUrl: normalized };
    this.saveConfig();
    this.emitState();
    return { success: true, apiUrl: this.config.apiUrl };
  }
}

module.exports = {
  BridgeCore,
  VALID_SOURCES,
  DEFAULT_API_URL,
  CONFIG_PATH,
};
