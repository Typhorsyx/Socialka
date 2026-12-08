'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Клиент определяет, что он в настольной обёртке, по window.socialkaDesktop.
// Захват звука ПК идёт через стандартный getDisplayMedia (обработчик в main.js); здесь трей и горячая клавиша.
contextBridge.exposeInMainWorld('socialkaDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('socialka:get-info'),
  retry: () => ipcRenderer.send('socialka:retry'),
  onWakeStatus: (callback) => { ipcRenderer.on('socialka:wake-status', (event, status) => callback(status)); },
  setState: (state) => ipcRenderer.send('socialka:state', { inCall: state?.inCall === true, muted: state?.muted === true }),
  googleSignIn: (lang) => ipcRenderer.invoke('socialka:google-sign-in', String(lang || '')),
  cancelGoogleSignIn: () => ipcRenderer.send('socialka:google-cancel'),
  onToggleMute: (callback) => { ipcRenderer.on('socialka:toggle-mute', () => callback()); },
});
