'use strict';

const { app, BrowserWindow, Menu, Tray, Notification, globalShortcut, session, shell, ipcMain, desktopCapturer, net } = require('electron');
const fs = require('fs');
const path = require('path');
const { startGoogleLogin } = require('./google-login');
const { inviteCodeFromArgv } = require('./invite-link');
const { HOTKEY_DEFAULT_MUTE, hotkeyIsValidAccelerator } = require('../public/hotkeys-core.js');

// Клиент грузится с сервера, поэтому обновления клиента приходят без пересборки .exe.
// Для разработки: $env:SOCIALKA_URL='http://localhost:3000'; npm run electron
const APP_URL = process.env.SOCIALKA_URL || 'https://socialka.onrender.com';
const APP_ORIGIN = new URL(APP_URL).origin;
const WAKE_PAGE = path.join(__dirname, 'wake.html');
const HEALTH_URL = new URL('/health', APP_URL).href;
const ALLOWED_PERMISSIONS = new Set(['media', 'audioCapture', 'clipboard-sanitized-write', 'fullscreen', 'notifications', 'display-capture']);

// Музыку, запущенную удалённо (без клика на этом устройстве), нужно играть без жеста пользователя.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const ICON_PATH = path.join(__dirname, 'tray.ico');
const { normalizeTheme, themeIconPath } = require('./theme-icon');
const DEFAULT_SETTINGS = { closeToTray: true, startMinimized: false, autoLaunch: false, trayHintShown: false, muteHotkey: HOTKEY_DEFAULT_MUTE, theme: 'classic' };

const TEXTS = {
  uk: { open: 'Відкрити Socialka', mute: 'Вимкнути мікрофон', unmute: 'Увімкнути мікрофон', closeToTray: 'Закриття вікна згортає в трей', startMinimized: 'Запускати згорнутим у трей', autoLaunch: 'Запускати разом з Windows', quit: 'Вийти', micOff: 'Мікрофон вимкнено', micOn: 'Мікрофон увімкнено', hint: 'Socialka працює в треї. Вийти можна через меню іконки.' },
  en: { open: 'Open Socialka', mute: 'Mute microphone', unmute: 'Unmute microphone', closeToTray: 'Closing the window minimizes to tray', startMinimized: 'Start minimized to tray', autoLaunch: 'Start with Windows', quit: 'Quit', micOff: 'Microphone muted', micOn: 'Microphone on', hint: 'Socialka keeps running in the tray. Quit from the tray icon menu.' },
};

let mainWindow = null;
let tray = null;
let isQuitting = false;
let settings = { ...DEFAULT_SETTINGS };
let callState = { inCall: false, muted: false };
let lastHotkeyAt = 0;
let loadToken = 0;
let googleLogin = null;
let pendingInviteCode = null; // код комнаты из ссылки socialka://join/КОД, ждёт, пока откроется клиент

function text() {
  const lang = String(app.getLocale() || 'en').slice(0, 2).toLowerCase();
  return TEXTS[lang] || TEXTS.en;
}

function settingsPath() { return path.join(app.getPath('userData'), 'desktop-settings.json'); }

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (typeof DEFAULT_SETTINGS[key] === 'boolean' && typeof saved[key] === 'boolean') settings[key] = saved[key];
    }
    if (hotkeyIsValidAccelerator(saved.muteHotkey)) settings.muteHotkey = saved.muteHotkey;
    settings.theme = normalizeTheme(saved.theme);
  } catch (error) { /* первого файла может не быть */ }
}

function saveSettings() {
  try { fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2)); } catch (error) { console.warn(`settings not saved: ${error.message}`); }
}

function applyAutoLaunch() {
  if (process.platform !== 'win32' || !app.isPackaged) return; // в режиме разработки не трогаем автозапуск
  try { app.setLoginItemSettings({ openAtLogin: settings.autoLaunch, args: ['--minimized'] }); } catch (error) { console.warn(`autolaunch failed: ${error.message}`); }
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Ссылка socialka://join/КОД: окно выводим вперёд, а код отдаём клиенту, когда страница приложения загружена.
function openInvite(code) {
  pendingInviteCode = code;
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  showWindow();
  deliverPendingInvite();
}

function deliverPendingInvite() {
  if (!pendingInviteCode || !mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (wc.isLoading() || !isAppUrl(wc.getURL())) return; // страница ещё грузится или это страница ожидания: отдадим после загрузки
  wc.send('socialka:invite', pendingInviteCode);
  pendingInviteCode = null;
}

function toggleMute() {
  if (!callState.inCall || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('socialka:toggle-mute');
}

function buildTrayMenu() {
  const tx = text();
  return Menu.buildFromTemplate([
    { label: tx.open, click: showWindow },
    { label: callState.muted ? tx.unmute : tx.mute, enabled: callState.inCall, accelerator: settings.muteHotkey, registerAccelerator: false, click: toggleMute },
    { type: 'separator' },
    { label: tx.closeToTray, type: 'checkbox', checked: settings.closeToTray, click: (item) => { settings.closeToTray = item.checked; saveSettings(); } },
    { label: tx.startMinimized, type: 'checkbox', checked: settings.startMinimized, click: (item) => { settings.startMinimized = item.checked; saveSettings(); } },
    { label: tx.autoLaunch, type: 'checkbox', checked: settings.autoLaunch, enabled: app.isPackaged, click: (item) => { settings.autoLaunch = item.checked; saveSettings(); applyAutoLaunch(); } },
    { type: 'separator' },
    { label: tx.quit, click: () => { isQuitting = true; app.quit(); } },
  ]);
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(buildTrayMenu());
  tray.setToolTip(callState.inCall && callState.muted ? `Socialka — ${text().micOff}` : 'Socialka');
}

// Иконка окна и трея по выбранному стилю. Если файла нет, остаётся прежняя.
function currentIconPath() {
  const file = themeIconPath(settings.theme, __dirname);
  return fs.existsSync(file) ? file : ICON_PATH;
}

function applyThemeIcon() {
  const file = currentIconPath();
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setIcon(file); } catch (error) { console.warn(`window icon not changed: ${error.message}`); }
  try { if (tray) tray.setImage(file); } catch (error) { console.warn(`tray icon not changed: ${error.message}`); }
}

function setupTray() {
  tray = new Tray(currentIconPath());
  tray.on('click', showWindow);
  refreshTray();
}

// Глобальная комбинация для микрофона (работает, даже когда окно свёрнуто). Возвращает true, если удалось занять комбинацию.
let registeredHotkey = '';

function registerMuteHotkey(accelerator) {
  if (registeredHotkey) { globalShortcut.unregister(registeredHotkey); registeredHotkey = ''; }
  let ok = false;
  try { ok = globalShortcut.register(accelerator, () => { lastHotkeyAt = Date.now(); toggleMute(); }); } catch (error) { ok = false; }
  if (ok) registeredHotkey = accelerator;
  else console.warn(`hotkey ${accelerator} is already used by another program`);
  return ok;
}

function setupHotkey() {
  registerMuteHotkey(settings.muteHotkey);
}

// Смена комбинации из настроек клиента. Если новая занята другой программой, остаётся прежняя.
function changeMuteHotkey(accelerator) {
  if (!hotkeyIsValidAccelerator(accelerator)) return { ok: false, error: 'invalid', accelerator: settings.muteHotkey };
  if (accelerator === settings.muteHotkey && registeredHotkey === accelerator) return { ok: true, accelerator };
  const previous = settings.muteHotkey;
  if (!registerMuteHotkey(accelerator)) {
    registerMuteHotkey(previous);
    return { ok: false, error: 'busy', accelerator: previous };
  }
  settings.muteHotkey = accelerator;
  saveSettings();
  refreshTray();
  return { ok: true, accelerator };
}

function isAppUrl(url) {
  try { return new URL(url).origin === APP_ORIGIN; } catch (error) { return false; }
}

function loadApp() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(APP_URL).catch(() => { /* ошибку обработает did-fail-load */ });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Проверка сервера: 'ok' (ответил наш /health), 'waking' (Render ещё просыпается) или 'offline' (нет сети).
// Заглушка Render вместо приложения отвечает HTML, поэтому «ok» признаём только по телу ответа.
async function checkServer(timeoutMs) {
  let timer = null;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
    const request = (async () => {
      const response = await net.fetch(HEALTH_URL, { cache: 'no-store' });
      const body = (await response.text()).slice(0, 32).trim();
      return response.ok && body === 'ok' ? 'ok' : 'waking';
    })();
    request.catch(() => {}); // если победил таймаут, поздняя ошибка не должна падать необработанной
    const result = await Promise.race([request, timeout]);
    return result === 'timeout' ? 'waking' : result;
  } catch (error) {
    return 'offline';
  } finally {
    clearTimeout(timer);
  }
}

// Вместо белой заглушки Render показываем свою страницу и ждём, пока сервер проснётся; потом открываем клиент.
async function startLoad() {
  const token = ++loadToken;
  const startedAt = Date.now();
  let wakeShown = false;
  const stale = () => token !== loadToken || !mainWindow || mainWindow.isDestroyed();
  while (!stale()) {
    const state = await checkServer(wakeShown ? 8000 : 5000);
    if (stale()) return;
    if (state === 'ok') { loadApp(); return; }
    if (!wakeShown) {
      wakeShown = true;
      try { await mainWindow.loadFile(WAKE_PAGE); } catch (error) { /* страница не открылась, попробуем на следующем круге */ wakeShown = false; }
      if (stale()) return;
    }
    if (wakeShown) mainWindow.webContents.send('socialka:wake-status', { state, startedAt });
    await sleep(2000);
  }
}

function setupPermissions() {
  const ses = session.defaultSession;
  const originOf = (details, webContents) => details?.requestingUrl || details?.securityOrigin || (webContents ? webContents.getURL() : '');
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && isAppUrl(originOf(details, webContents)));
  });
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    return ALLOWED_PERMISSIONS.has(permission) && isAppUrl(requestingOrigin || originOf(details, webContents));
  });
}

// Захват звука ПК (этап E3): клиент вызывает getDisplayMedia({ video, audio }), а мы без диалога
// отдаём экран (видео почти не используется) и системный звук Windows (loopback).
// restrictOwnAudio из клиента (Electron 43.4+) исключает из захвата звук самого приложения, то есть голоса звонка.
// Показ экрана в комнате: клиент рисует свой выбор источника (в Electron нет встроенного окна выбора),
// присылает выбранный id через socialka:screen-select, затем вызывает getDisplayMedia, а обработчик ниже
// отдаёт именно этот источник (один раз и только в течение нескольких секунд).
const SCREEN_SELECT_TTL_MS = 20000;
const SCREEN_SOURCE_ID = /^(screen|window):[0-9]+:[0-9]+$/;
let pendingScreenShare = null;

function consumePendingScreenShare() {
  const pending = pendingScreenShare;
  pendingScreenShare = null;
  return pending && Date.now() - pending.at < SCREEN_SELECT_TTL_MS ? pending : null;
}

function setupSystemAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!isAppUrl(request.securityOrigin || '')) { callback(null); return; }
      const pending = consumePendingScreenShare();
      if (pending) {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find((item) => item.id === pending.id);
        if (!source) { callback(null); return; }
        const streams = { video: source };
        // Звук системы (loopback) есть только в Windows; restrictOwnAudio из клиента убирает из него голоса звонка.
        if (pending.audio && request.audioRequested && process.platform === 'win32') streams.audio = 'loopback';
        callback(streams);
        return;
      }
      if (process.platform !== 'win32' || !request.audioRequested) { callback(null); return; }
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) { callback(null); return; }
      callback({ video: sources[0], audio: 'loopback' });
    } catch (error) {
      console.warn(`display media request failed: ${error?.message || error}`);
      try { callback(null); } catch (ignored) { /* уже отвечено */ }
    }
  });

  ipcMain.handle('socialka:screen-sources', async (event) => {
    if (!isAppUrl(event.senderFrame?.url || '')) return [];
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
    return sources
      .filter((source) => SCREEN_SOURCE_ID.test(source.id) && (source.id.startsWith('screen:') || source.name))
      .map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnail: source.thumbnail && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : '',
        icon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : ''
      }));
  });

  ipcMain.handle('socialka:screen-select', (event, selection) => {
    if (!isAppUrl(event.senderFrame?.url || '') || !selection || typeof selection.id !== 'string' || !SCREEN_SOURCE_ID.test(selection.id)) return false;
    pendingScreenShare = { id: selection.id, audio: selection.audio === true, at: Date.now() };
    return true;
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 780,
    minWidth: 380,
    minHeight: 560,
    show: false,
    title: 'Socialka',
    backgroundColor: '#17143a',
    icon: currentIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  const startHidden = process.argv.includes('--minimized') || settings.startMinimized;
  mainWindow.once('ready-to-show', () => { if (!startHidden) mainWindow.show(); });

  // Закрытие окна сворачивает в трей (звонок продолжается); полностью выйти можно через меню значка.
  mainWindow.on('close', (event) => {
    if (isQuitting || !settings.closeToTray) return;
    event.preventDefault();
    mainWindow.hide();
    if (!settings.trayHintShown && Notification.isSupported()) {
      settings.trayHintShown = true;
      saveSettings();
      new Notification({ title: 'Socialka', body: text().hint, silent: true }).show();
    }
  });

  const wc = mainWindow.webContents;

  // Внешние ссылки (например, из чата) открываем в браузере по умолчанию.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (isAppUrl(url) || url.startsWith('file://')) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // Нет сети / сервер спит или недоступен -> запасная страница с автоповтором.
  wc.on('did-finish-load', deliverPendingInvite);
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = загрузка отменена
    if (validatedURL && validatedURL.startsWith('file://')) return;
    console.warn(`load failed: ${errorDescription} (${errorCode})`);
    void startLoad();
  });

  // Без меню горячие клавиши не работают, поэтому добавляем нужные вручную.
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
      wc.toggleDevTools();
      event.preventDefault();
    } else if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
      if (wc.getURL().startsWith('file://')) void startLoad(); else wc.reload();
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; loadToken += 1; });
  void startLoad();
}

// Одно окно: второй запуск лишь выводит первое на передний план.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    const code = inviteCodeFromArgv(argv);
    if (code) openInvite(code); else showWindow();
  });

  ipcMain.on('socialka:retry', () => { void startLoad(); });
  // Клиент сообщает выбранный стиль: меняем иконку окна и трея и запоминаем, чтобы при следующем запуске она была уже нужной.
  ipcMain.on('socialka:theme', (event, theme) => {
    if (!isAppUrl(event.senderFrame?.url || '')) return;
    const next = normalizeTheme(theme);
    if (next === settings.theme) return;
    settings.theme = next;
    saveSettings();
    applyThemeIcon();
  });
  // Клиент сообщает, идёт ли звонок и выключен ли микрофон (для меню трея и уведомления от горячей клавиши).
  ipcMain.on('socialka:state', (event, state) => {
    if (!isAppUrl(event.senderFrame?.url || '') || !state || typeof state !== 'object') return;
    const next = { inCall: state.inCall === true, muted: state.muted === true };
    const mutedChanged = next.inCall && callState.inCall && next.muted !== callState.muted;
    callState = next;
    refreshTray();
    if (mutedChanged && Date.now() - lastHotkeyAt < 1500 && Notification.isSupported()) {
      new Notification({ title: 'Socialka', body: next.muted ? text().micOff : text().micOn, silent: true }).show();
    }
  });
  // Этап G3: вход через Google в системном браузере (окно Electron Google не пускает). Возвращает { ok, token } или { ok: false, error }.
  ipcMain.handle('socialka:google-sign-in', async (event, lang) => {
    if (!isAppUrl(event.senderFrame?.url || '')) return { ok: false, error: 'forbidden' };
    if (googleLogin) googleLogin.cancel();
    const login = startGoogleLogin({ appOrigin: APP_ORIGIN, lang: String(lang || ''), openExternal: (url) => shell.openExternal(url) });
    googleLogin = login;
    try {
      const { token } = await login.promise;
      showWindow(); // человек вернулся из браузера: выводим приложение на передний план
      return { ok: true, token };
    } catch (error) {
      return { ok: false, error: error?.code || 'failed' };
    } finally {
      if (googleLogin === login) googleLogin = null;
    }
  });
  ipcMain.on('socialka:google-cancel', (event) => {
    if (isAppUrl(event.senderFrame?.url || '') && googleLogin) googleLogin.cancel();
  });
  ipcMain.handle('socialka:get-hotkey', (event) => {
    if (!isAppUrl(event.senderFrame?.url || '')) return null;
    return { accelerator: settings.muteHotkey, defaultAccelerator: HOTKEY_DEFAULT_MUTE, registered: registeredHotkey === settings.muteHotkey };
  });
  ipcMain.handle('socialka:set-hotkey', (event, accelerator) => {
    if (!isAppUrl(event.senderFrame?.url || '')) return { ok: false, error: 'forbidden', accelerator: settings.muteHotkey };
    return changeMuteHotkey(accelerator);
  });
  ipcMain.handle('socialka:get-info', () => ({ version: app.getVersion(), electron: process.versions.electron, url: APP_URL }));

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    if (process.platform === 'win32') app.setAppUserModelId('com.typhorsyx.socialka');
    loadSettings();
    applyAutoLaunch();
    // Ссылки socialka://join/КОД открывают это приложение (регистрация в Windows при первом запуске установленной версии).
    if (app.isPackaged) {
      try { app.setAsDefaultProtocolClient('socialka'); } catch (error) { console.warn(`protocol not registered: ${error.message}`); }
    }
    pendingInviteCode = inviteCodeFromArgv(process.argv);
    setupTray();
    setupHotkey();
    setupPermissions();
    setupSystemAudioCapture();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('before-quit', () => { isQuitting = true; });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (googleLogin) googleLogin.cancel(); });
  app.on('window-all-closed', () => { if (isQuitting || !settings.closeToTray) app.quit(); });
}
