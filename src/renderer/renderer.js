'use strict';

const appEl = document.getElementById('app');
const versionBadgeEl = document.getElementById('version-badge');
const updateBannerEl = document.getElementById('update-banner');
const updateInlineMsgEl = document.getElementById('update-inline-msg');
const autoLaunchChk = document.getElementById('auto-launch-chk');
const checkUpdatesBtn = document.getElementById('check-updates-btn');
const apiUrlInput = document.getElementById('api-url-input');
const saveApiBtn = document.getElementById('save-api-btn');
const apiMsgEl = document.getElementById('api-msg');

const ALL_SOURCES = ['Spotify', 'YouTube Music', 'YouTube'];
let currentState = null;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sourceDotClass(source) {
  const s = String(source || '').toLowerCase();
  if (s.includes('spotify')) return 'spotify';
  if (s.includes('music')) return 'ytmusic';
  return 'youtube';
}

function formatTime(ms) {
  const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min + ':' + String(sec).padStart(2, '0');
}

function renderUpdate(update) {
  if (!update) return;

  const isBusy = update.status === 'checking' || update.status === 'downloading';
  checkUpdatesBtn.disabled = isBusy;
  checkUpdatesBtn.textContent =
    update.status === 'checking'
      ? 'Verificando...'
      : update.status === 'downloading'
        ? 'Baixando...'
        : 'Verificar atualizações';

  if (update.status === 'downloaded') {
    updateBannerEl.classList.remove('hidden');
    updateBannerEl.innerHTML =
      '<div><strong>Nova versão v' + esc(update.version) + ' pronta!</strong> Reinicie para aplicar a atualização.</div>' +
      '<button id="install-update-btn" class="primary" type="button">Reiniciar e atualizar</button>';
    const btn = document.getElementById('install-update-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        void window.bridgeApi.installUpdate();
      });
    }
    updateInlineMsgEl.textContent = '';
    updateInlineMsgEl.className = 'inline-msg ok';
    return;
  }

  if (update.status === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(update.percent || 0)));
    updateBannerEl.classList.remove('hidden');
    updateBannerEl.innerHTML =
      '<div>Baixando atualização v' + esc(update.version) + '... ' + pct + '%</div>' +
      '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>';
    updateInlineMsgEl.textContent = '';
    return;
  }

  updateBannerEl.classList.add('hidden');
  updateBannerEl.innerHTML = '';

  if (update.message) {
    updateInlineMsgEl.textContent = update.message;
    updateInlineMsgEl.className =
      'inline-msg ' + (update.status === 'error' ? 'err' : update.status === 'not-available' ? 'ok' : '');
  } else {
    updateInlineMsgEl.textContent = '';
  }
}

function renderState(s) {
  if (!s) return;
  currentState = s;

  if (s.appVersion) {
    versionBadgeEl.textContent = 'v' + s.appVersion;
  }

  autoLaunchChk.checked = Boolean(s.autoLaunch);

  if (document.activeElement !== apiUrlInput && s.apiUrl) {
    apiUrlInput.value = s.apiUrl;
  }

  renderUpdate(s.update);

  let html = '';

  // Account Status Card
  if (s.linked) {
    html += '<div class="box">';
    html += '<div class="status-row">';
    html += '<div class="status-info">';
    html += '<div class="badge on"><span class="dot"></span><span class="badge-text">Vinculado: ' + esc(s.userName || 'Conta') + '</span></div>';
    if (s.lastPushAt) {
      html += '<div class="status-meta">Último envio: ' + esc(new Date(s.lastPushAt).toLocaleTimeString()) + '</div>';
    }
    html += '</div>';
    html += '<button id="unlink-btn" class="danger-sm" type="button">Desvincular</button>';
    html += '</div>';
    if (s.lastPushError) {
      html += '<div class="err">Erro de envio: ' + esc(s.lastPushError) + '</div>';
    }
    html += '</div>';
  } else {
    html += '<div class="box">';
    html += '<div class="status-row" style="margin-bottom:10px">';
    html += '<div class="badge off"><span class="dot"></span><span>Não vinculado</span></div>';
    html += '</div>';
    html += '<button id="link-btn" class="primary" type="button">Vincular com TuneTracker</button>';
    html += '</div>';
  }

  // Pairing Code Card
  if (s.pairing) {
    html += '<div class="box pairing-box">';
    html += '<div class="code-label">Confirme este código no navegador:</div>';
    html += '<div class="code">' + esc(s.pairing.code) + '</div>';
    html += '<div class="code-label" style="color:#d4d4d8">' + (s.pairing.status === 'expired' ? 'Código expirado. Gere outro.' : 'Aguardando aprovação...') + '</div>';
    html += '</div>';
  }

  // Now Playing Card
  if (s.track) {
    const isPlaying = s.track.event_type === 'playing';
    const dotCls = sourceDotClass(s.track.source);
    const hasTime = Number(s.track.duration_ms || 0) > 0;
    const progressPct = hasTime
      ? Math.max(0, Math.min(100, (Number(s.track.progress_ms || 0) / Number(s.track.duration_ms)) * 100))
      : 0;

    html += '<div class="box now-playing">';
    html += '<div class="track">';
    if (s.track.image_url && String(s.track.image_url).startsWith('data:image/')) {
      html += '<img class="cover" src="' + esc(s.track.image_url) + '" alt="" />';
    } else {
      html += '<div class="cover cover-empty">♪</div>';
    }
    html += '<div class="meta">';
    html += '<div class="title">' + esc(s.track.music_name || 'Sem título') + '</div>';
    html += '<div class="artist">' + esc(s.track.artist_name || 'Artista desconhecido') + '</div>';
    html += '<div class="track-tags">';
    html += '<span class="source-pill"><span class="source-dot ' + dotCls + '"></span>' + esc(s.track.source || 'Player') + '</span>';
    html += '<span class="eq' + (isPlaying ? ' active' : '') + '"><span></span><span></span><span></span></span>';
    html += '<span style="font-size:10.5px;color:' + (isPlaying ? '#5eead4' : '#71717a') + '">' + (isPlaying ? 'Tocando' : 'Pausado') + '</span>';
    html += '</div>';
    html += '</div></div>';

    if (hasTime) {
      html += '<div class="track-timeline">';
      html += '<span class="track-time">' + formatTime(s.track.progress_ms) + '</span>';
      html += '<div class="track-bar"><div class="track-bar-fill" style="width:' + progressPct.toFixed(1) + '%"></div></div>';
      html += '<span class="track-time">' + formatTime(s.track.duration_ms) + '</span>';
      html += '</div>';
    }
    html += '</div>';
  } else {
    html += '<div class="box muted" style="text-align:center;padding:18px 14px">Nenhuma música permitida detectada no momento.</div>';
  }

  // Allowed Sources Card
  const active = Array.isArray(s.allowedSources) ? s.allowedSources : ALL_SOURCES;
  html += '<div class="box">';
  html += '<div class="section-head"><span class="section-title">Fontes permitidas</span><span class="section-sub">Ordem de prioridade</span></div>';
  html += '<div class="sources">';
  for (let i = 0; i < ALL_SOURCES.length; i++) {
    const name = ALL_SOURCES[i];
    const checked = active.includes(name) ? ' checked' : '';
    const dotCls = sourceDotClass(name);
    html += '<label class="source-row">';
    html += '<span class="source-left"><span class="prio-chip">#' + (i + 1) + '</span><span class="source-dot ' + dotCls + '"></span><span class="source-name">' + esc(name) + '</span></span>';
    html += '<span class="switch"><input type="checkbox" class="src-chk" value="' + esc(name) + '"' + checked + ' /><span class="slider"></span></span>';
    html += '</label>';
  }
  html += '</div>';
  html += '<div class="hint">Lives (ex: Twitch) e outras abas do navegador são filtradas automaticamente.</div>';
  html += '</div>';

  appEl.innerHTML = html;

  const linkBtn = document.getElementById('link-btn');
  if (linkBtn) {
    linkBtn.addEventListener('click', async () => {
      linkBtn.disabled = true;
      const result = await window.bridgeApi.link();
      linkBtn.disabled = false;
      if (!result?.ok) {
        alert(result?.error || 'Erro ao iniciar vínculo');
      }
    });
  }

  const unlinkBtn = document.getElementById('unlink-btn');
  if (unlinkBtn) {
    unlinkBtn.addEventListener('click', async () => {
      unlinkBtn.disabled = true;
      await window.bridgeApi.unlink();
    });
  }

  const checkboxes = Array.from(document.querySelectorAll('.src-chk'));
  for (const checkbox of checkboxes) {
    checkbox.addEventListener('change', async () => {
      const selected = checkboxes.filter((c) => c.checked).map((c) => c.value);
      if (selected.length === 0) {
        checkbox.checked = true;
        alert('Mantenha pelo menos uma fonte selecionada.');
        return;
      }
      const res = await window.bridgeApi.setSources(selected);
      if (!res?.ok) {
        alert(res?.error || 'Erro ao atualizar fontes');
      }
    });
  }
}

autoLaunchChk.addEventListener('change', async () => {
  await window.bridgeApi.setAutoLaunch(autoLaunchChk.checked);
});

checkUpdatesBtn.addEventListener('click', async () => {
  await window.bridgeApi.checkUpdates();
});

saveApiBtn.addEventListener('click', async () => {
  const value = apiUrlInput.value.trim();
  const res = await window.bridgeApi.setApiUrl(value);
  if (res?.ok) {
    apiMsgEl.textContent = 'URL salva!';
    apiMsgEl.className = 'inline-msg ok';
  } else {
    apiMsgEl.textContent = res?.error || 'URL inválida.';
    apiMsgEl.className = 'inline-msg err';
  }
});

window.bridgeApi.onState((nextState) => renderState(nextState));
window.bridgeApi.onUpdateStatus((update) => {
  if (currentState) currentState.update = update;
  renderUpdate(update);
});

window.bridgeApi.getState().then(renderState).catch((err) => {
  appEl.innerHTML = '<div class="box"><div class="err">Erro ao carregar estado: ' + esc(err?.message || err) + '</div></div>';
});
