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

function renderUpdate(update) {
  if (!update) return;

  const isBusy = update.status === 'checking' || update.status === 'downloading';
  checkUpdatesBtn.disabled = isBusy;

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

  if (s.linked) {
    html += '<div class="box"><div class="badge on"><span class="dot"></span>Vinculado: ' + esc(s.userName || 'Conta') + '</div>';
    if (s.lastPushAt) {
      html += '<div class="hint" style="margin-top:6px">Último envio: ' + esc(new Date(s.lastPushAt).toLocaleTimeString()) + '</div>';
    }
    if (s.lastPushError) {
      html += '<div class="err">Erro de envio: ' + esc(s.lastPushError) + '</div>';
    }
    html += '</div>';
  } else {
    html += '<div class="box"><div class="badge off"><span class="dot"></span>Não vinculado</div></div>';
  }

  if (s.pairing) {
    html += '<div class="box">';
    html += '<div class="code-label">Confirme este código no navegador:</div>';
    html += '<div class="code">' + esc(s.pairing.code) + '</div>';
    html += '<div class="code-label" style="color:#d4d4d8">' + (s.pairing.status === 'expired' ? 'Código expirado. Gere outro.' : 'Aguardando aprovação...') + '</div>';
    html += '</div>';
  }

  if (s.track) {
    html += '<div class="box"><div class="track">';
    if (s.track.image_url && String(s.track.image_url).startsWith('data:image/')) {
      html += '<img class="cover" src="' + esc(s.track.image_url) + '" alt="" />';
    } else {
      html += '<div class="cover"></div>';
    }
    html += '<div class="meta">';
    html += '<div class="title">' + esc(s.track.music_name || 'Sem título') + '</div>';
    html += '<div class="artist">' + esc(s.track.artist_name || '') + ' • ' + esc(s.track.source || '') + ' (' + esc(s.track.event_type) + ')</div>';
    html += '</div></div></div>';
  } else {
    html += '<div class="box muted">Nenhuma música permitida detectada.</div>';
  }

  const active = Array.isArray(s.allowedSources) ? s.allowedSources : ALL_SOURCES;
  html += '<div class="box"><div class="section-title">Fontes permitidas (ordem de prioridade)</div><div class="sources">';
  for (let i = 0; i < ALL_SOURCES.length; i++) {
    const name = ALL_SOURCES[i];
    const checked = active.includes(name) ? ' checked' : '';
    html += '<label class="source-item"><input type="checkbox" class="src-chk" value="' + esc(name) + '"' + checked + ' />' + (i + 1) + '. ' + esc(name) + '</label>';
  }
  html += '</div><div class="hint">Lives (ex: Twitch) e outras abas são filtradas automaticamente.</div></div>';

  if (s.linked) {
    html += '<button id="unlink-btn" class="danger" type="button">Desvincular computador</button>';
  } else {
    html += '<button id="link-btn" class="primary" type="button">Vincular com TuneTracker</button>';
  }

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
