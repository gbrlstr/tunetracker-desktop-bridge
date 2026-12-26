'use strict';

const path = require('node:path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  shell,
  nativeImage,
  safeStorage,
} = require('electron');
const { autoUpdater } = require('electron-updater');
const { BridgeCore } = require('./bridge-core');

const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');
const UPDATE_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 horas

let mainWindow = null;
let tray = null;
let bridgeCore = null;
let isQuitting = false;
let updateCheckTimer = null;

let updateState = {
  status: 'idle', // idle | checking | available | downloading | downloaded | not-available | error
  version: app.getVersion(),
  percent: 0,
  message: '',
};

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function openExternalSafe(url) {
  if (isSafeExternalUrl(url)) {
    void shell.openExternal(url);
  }
}

function getAutoLaunchEnabled() {
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

function setAutoLaunchEnabled(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
  } catch (err) {
    console.error('[App] Falha ao configurar inicialização automática:', err.message);
  }
  updateTrayMenu();
  return getAutoLaunchEnabled();
}

function getFullState() {
  return {
    ...(bridgeCore ? bridgeCore.getState() : {}),
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    autoLaunch: getAutoLaunchEnabled(),
    update: updateState,
  };
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function setUpdateState(next) {
  updateState = { ...updateState, ...next };
  sendToRenderer('bridge:update-status', updateState);
  updateTrayMenu();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const state = bridgeCore ? bridgeCore.getState() : null;
  const trackLabel = state?.track?.music_name
    ? `♪ ${state.track.artist_name ? state.track.artist_name + ' — ' : ''}${state.track.music_name}`.slice(0, 60)
    : 'Nenhuma música ativa';

  const updateLabel =
    updateState.status === 'downloaded'
      ? `Reiniciar e atualizar (v${updateState.version})`
      : updateState.status === 'downloading'
        ? `Baixando atualização... ${Math.round(updateState.percent || 0)}%`
        : 'Verificar atualizações';

  const menu = Menu.buildFromTemplate([
    { label: `TuneTracker Bridge v${app.getVersion()}`, enabled: false },
    { label: trackLabel, enabled: false },
    { type: 'separator' },
    { label: 'Abrir', click: () => showMainWindow() },
    {
      label: 'Iniciar com o Windows',
      type: 'checkbox',
      checked: getAutoLaunchEnabled(),
      click: (item) => {
        setAutoLaunchEnabled(item.checked);
        sendToRenderer('bridge:state', getFullState());
      },
    },
    {
      label: updateLabel,
      enabled: updateState.status !== 'checking' && updateState.status !== 'downloading',
      click: () => {
        if (updateState.status === 'downloaded') {
          isQuitting = true;
          autoUpdater.quitAndInstall();
        } else {
          void checkForUpdates(true);
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Sair',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.setToolTip(`TuneTracker Desktop Bridge\n${trackLabel}`);
}

function createTray() {
  let icon = nativeImage.createFromPath(ICON_PATH);
  if (!icon.isEmpty()) {
    icon = icon.resize({ width: 16, height: 16 });
  }
  tray = new Tray(icon);
  tray.on('click', () => toggleMainWindow());
  tray.on('double-click', () => showMainWindow());
  updateTrayMenu();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 440,
    height: 720,
    resizable: false,
    maximizable: false,
    backgroundColor: '#09090d',
    autoHideMenuBar: true,
    show: false,
    title: 'TuneTracker Desktop Bridge',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: 'deny' };
  });
}

function formatUpdaterError(err) {
  const raw = String(err?.message || err || '').trim();
  const statusCode = err?.statusCode || err?.status;

  if (statusCode === 404 || /\b404\b|no published versions/i.test(raw)) {
    return 'Nenhuma atualização publicada ainda.';
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET_DISCONNECTED/i.test(raw)) {
    return 'Sem conexão para verificar atualizações.';
  }
  if (statusCode === 403 || statusCode === 429 || /\b(403|429)\b/.test(raw)) {
    return 'Limite de verificação atingido. Tente novamente mais tarde.';
  }
  if (!raw) {
    return 'Não foi possível verificar atualizações.';
  }

  const firstLine = raw.split(/\r?\n/)[0].trim();
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    setUpdateState({
      status: 'checking',
      percent: 0,
      message: 'Verificando atualizações...',
    });
  });

  autoUpdater.on('update-available', (info) => {
    setUpdateState({
      status: 'available',
      version: info?.version || '',
      percent: 0,
      message: `Nova versão v${info?.version || ''} encontrada. Baixando...`,
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    setUpdateState({
      status: 'downloading',
      percent: Number(progress?.percent || 0),
      message: `Baixando atualização... ${Math.round(progress?.percent || 0)}%`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    setUpdateState({
      status: 'downloaded',
      version: info?.version || '',
      percent: 100,
      message: `Versão v${info?.version || ''} pronta para instalar.`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    setUpdateState({
      status: 'not-available',
      version: app.getVersion(),
      percent: 0,
      message: 'Você já está na versão mais recente.',
    });
  });

  autoUpdater.on('error', (err) => {
    console.error('[Updater] Error:', err?.message || err);
    setUpdateState({
      status: 'error',
      percent: 0,
      message: formatUpdaterError(err),
    });
  });

  if (app.isPackaged) {
    setTimeout(() => void checkForUpdates(false), 5000);
    updateCheckTimer = setInterval(() => void checkForUpdates(false), UPDATE_INTERVAL_MS);
  }
}

async function checkForUpdates(manual = false) {
  if (!app.isPackaged) {
    if (manual) {
      setUpdateState({
        status: 'not-available',
        version: app.getVersion(),
        percent: 0,
        message: 'Atualizações automáticas funcionam apenas no app instalado (.exe).',
      });
    }
    return updateState;
  }

  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    setUpdateState({
      status: 'error',
      percent: 0,
      message: formatUpdaterError(err),
    });
  }
  return updateState;
}

function registerIpc() {
  ipcMain.handle('bridge:get-state', () => getFullState());

  ipcMain.handle('bridge:link', async () => {
    try {
      const data = await bridgeCore.beginPairing();
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bridge:unlink', () => {
    return bridgeCore.unlink();
  });

  ipcMain.handle('bridge:set-sources', (_event, sources) => {
    try {
      const data = bridgeCore.setAllowedSources(sources);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bridge:set-api-url', (_event, url) => {
    try {
      const data = bridgeCore.setApiUrl(url);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bridge:set-auto-launch', (_event, enabled) => {
    const active = setAutoLaunchEnabled(enabled);
    sendToRenderer('bridge:state', getFullState());
    return { ok: true, autoLaunch: active };
  });

  ipcMain.handle('bridge:check-updates', async () => {
    return await checkForUpdates(true);
  });

  ipcMain.handle('bridge:install-update', () => {
    if (updateState.status === 'downloaded') {
      isQuitting = true;
      autoUpdater.quitAndInstall();
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('bridge:open-external', (_event, url) => {
    openExternalSafe(url);
    return { ok: true };
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;

  if (process.platform === 'win32') {
    app.setAppUserModelId('com.tunetrackerpro.desktop-bridge');
  }

  const canEncrypt = safeStorage.isEncryptionAvailable();
  bridgeCore = new BridgeCore({
    openExternal: openExternalSafe,
    defaultApiUrl: app.isPackaged
      ? 'https://api.tunetrackerpro.com/v1'
      : 'http://127.0.0.1:3001/api/v1',
    encryptSecret: canEncrypt
      ? (plain) => safeStorage.encryptString(String(plain)).toString('base64')
      : null,
    decryptSecret: canEncrypt
      ? (enc) => safeStorage.decryptString(Buffer.from(String(enc), 'base64'))
      : null,
  });
  bridgeCore.on('state', () => {
    sendToRenderer('bridge:state', getFullState());
    updateTrayMenu();
  });

  registerIpc();
  createTray();
  createWindow();
  bridgeCore.start();
  setupAutoUpdater();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (bridgeCore) {
    bridgeCore.stop();
  }
});

app.on('window-all-closed', () => {
  // Mantém o app ativo na bandeja do sistema (System Tray)
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
