'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Клиент определяет, что он в настольной обёртке, по window.socialkaDesktop.
// Сюда же в этапах E3/E4 добавятся захват звука ПК, трей и горячие клавиши.
contextBridge.exposeInMainWorld('socialkaDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('socialka:get-info'),
  retry: () => ipcRenderer.send('socialka:retry'),
});
