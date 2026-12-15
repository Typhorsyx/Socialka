'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Клиент определяет, что он в настольной обёртке, по window.socialkaDesktop.
// Захват звука ПК идёт через стандартный getDisplayMedia (обработчик в main.js); здесь трей и горячая клавиша.
contextBridge.exposeInMainWorld('socialkaDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('socialka:get-info'),
  retry: () => ipcRenderer.send('socialka:retry'),
  setTheme: (theme) => ipcRenderer.send('socialka:theme', String(theme || '')),
  onWakeStatus: (callback) => { ipcRenderer.on('socialka:wake-status', (event, status) => callback(status)); },
  setState: (state) => ipcRenderer.send('socialka:state', { inCall: state?.inCall === true, muted: state?.muted === true }),
  googleSignIn: (lang) => ipcRenderer.invoke('socialka:google-sign-in', String(lang || '')),
  cancelGoogleSignIn: () => ipcRenderer.send('socialka:google-cancel'),
  getScreenSources: () => ipcRenderer.invoke('socialka:screen-sources'),
  selectScreenSource: (selection) => ipcRenderer.invoke('socialka:screen-select', { id: String(selection?.id || ''), audio: selection?.audio === true }),
  onInvite: (callback) => { ipcRenderer.on('socialka:invite', (event, code) => callback(String(code || ''))); },
  getMuteHotkey: () => ipcRenderer.invoke('socialka:get-hotkey'),
  setMuteHotkey: (accelerator) => ipcRenderer.invoke('socialka:set-hotkey', String(accelerator || '')),
  onToggleMute: (callback) => { ipcRenderer.on('socialka:toggle-mute', () => callback()); },
});
