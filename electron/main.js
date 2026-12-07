'use strict';

const { app, BrowserWindow, Menu, session, shell, ipcMain, desktopCapturer } = require('electron');
const path = require('path');

// Клиент грузится с сервера, поэтому обновления клиента приходят без пересборки .exe.
// Для разработки: $env:SOCIALKA_URL='http://localhost:3000'; npm run electron
const APP_URL = process.env.SOCIALKA_URL || 'https://socialka.onrender.com';
const APP_ORIGIN = new URL(APP_URL).origin;
const OFFLINE_PAGE = path.join(__dirname, 'offline.html');
const ALLOWED_PERMISSIONS = new Set(['media', 'audioCapture', 'clipboard-sanitized-write', 'fullscreen', 'notifications', 'display-capture']);

// Музыку, запущенную удалённо (без клика на этом устройстве), нужно играть без жеста пользователя.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow = null;

function isAppUrl(url) {
  try { return new URL(url).origin === APP_ORIGIN; } catch (error) { return false; }
}

function loadApp() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(APP_URL).catch(() => { /* ошибку обработает did-fail-load */ });
}

function showOffline() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(OFFLINE_PAGE).catch(() => {});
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
function setupSystemAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (process.platform !== 'win32' || !request.audioRequested || !isAppUrl(request.securityOrigin || '')) { callback(null); return; }
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) { callback(null); return; }
      callback({ video: sources[0], audio: 'loopback' });
    } catch (error) {
      console.warn(`display media request failed: ${error?.message || error}`);
      try { callback(null); } catch (ignored) { /* уже отвечено */ }
    }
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
  mainWindow.once('ready-to-show', () => mainWindow.show());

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
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = загрузка отменена
    if (validatedURL && validatedURL.startsWith('file://')) return;
    console.warn(`load failed: ${errorDescription} (${errorCode})`);
    showOffline();
  });

  // Без меню горячие клавиши не работают, поэтому добавляем нужные вручную.
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) {
      wc.toggleDevTools();
      event.preventDefault();
    } else if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
      if (wc.getURL().startsWith('file://')) loadApp(); else wc.reload();
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
  loadApp();
}

// Одно окно: второй запуск лишь выводит первое на передний план.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  ipcMain.on('socialka:retry', () => loadApp());
  ipcMain.handle('socialka:get-info', () => ({ version: app.getVersion(), electron: process.versions.electron, url: APP_URL }));

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    setupPermissions();
    setupSystemAudioCapture();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => app.quit());
}
