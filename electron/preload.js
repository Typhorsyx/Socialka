'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Клиент определяет, что он в настольной обёртке, по window.socialkaDesktop.
// Захват звука ПК идёт через стандартный getDisplayMedia (обработчик в main.js); здесь трей и горячая клавиша.
contextBridge.exposeInMainWorld('socialkaDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('socialka:get-info'),
  retry: () => ipcRenderer.send('socialka:retry'),
  setState: (state) => ipcRenderer.send('socialka:state', { inCall: state?.inCall === true, muted: state?.muted === true }),
  onToggleMute: (callback) => { ipcRenderer.on('socialka:toggle-mute', () => callback()); },
});
