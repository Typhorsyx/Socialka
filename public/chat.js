// Stage 9: room chat. Messages live on the server only while the room is alive (the last 100).
// Classic script loaded after app.js; shares its globals (send, localPeerId, roomCode, ...).
'use strict';

const chatOverlay = document.getElementById('chat-overlay');
const chatOpenButton = document.getElementById('chat-open');
const chatBadge = document.getElementById('chat-badge');
const chatCloseButton = document.getElementById('chat-close');
const chatPreview = document.getElementById('chat-preview');
const chatPreviewName = document.getElementById('chat-preview-name');
const chatPreviewText = document.getElementById('chat-preview-text');
const chatList = document.getElementById('chat-list');
const chatInput = document.getElementById('chat-input');
const chatSendButton = document.getElementById('chat-send');
const CHAT_MAX_LENGTH_CLIENT = 500;

const chatState = { messages: [], ids: new Set(), unread: 0, previewTimer: null, newId: '' };

function chatFormatTime(at) {
  try { return new Date(at).toLocaleTimeString(getLanguage(), { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

// Plain text with clickable http(s) links, built with DOM nodes only (never innerHTML).
function chatAppendText(parent, text) {
  const pattern = /https?:\/\/[^\s<>"']+/gi;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    let url = match[0];
    let trailing = '';
    const stripped = url.match(/[.,;:!?)\]}]+$/);
    if (stripped) { trailing = stripped[0]; url = url.slice(0, -trailing.length); }
    if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = url;
    parent.append(link);
    if (trailing) parent.append(document.createTextNode(trailing));
    last = match.index + match[0].length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function chatIsOpen() { return Boolean(chatOverlay) && !chatOverlay.hidden; }

function chatRender() {
  if (!chatOverlay) return;
  chatList.replaceChildren();
  if (!chatState.messages.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-empty';
    empty.textContent = t('No messages yet. Messages are kept only while the room exists.');
    chatList.append(empty);
  }
  for (const entry of chatState.messages) {
    const mine = Boolean(localPeerId) && entry.from === localPeerId;
    const row = document.createElement('div');
    row.className = `chat-message${mine ? ' is-mine' : ''}${entry.id === chatState.newId ? ' is-new' : ''}`;
    const head = document.createElement('small');
    head.className = 'chat-meta';
    head.textContent = `${mine ? t('You') : entry.name} · ${chatFormatTime(entry.at)}`;
    const body = document.createElement('div');
    body.className = 'chat-text';
    chatAppendText(body, entry.text);
    row.append(head, body);
    chatList.append(row);
  }
  chatState.newId = '';
  chatList.scrollTop = chatList.scrollHeight;
  chatBadge.hidden = chatState.unread === 0;
  chatBadge.textContent = chatState.unread > 9 ? '9+' : String(chatState.unread);
  chatOpenButton.setAttribute('aria-label', chatState.unread > 0 ? `${t('Chat')}: ${t('{n} new', { n: chatState.unread })}` : t('Chat'));
}

// A short banner with the newest message while the chat is closed, so nothing is missed.
function chatShowPreview(entry) {
  clearTimeout(chatState.previewTimer);
  chatPreviewName.textContent = entry.name;
  chatPreviewText.textContent = entry.text.replace(/\s+/g, ' ');
  chatPreview.hidden = false;
  chatPreview.classList.remove('is-leaving');
  chatState.previewTimer = setTimeout(chatHidePreview, 5000);
}

function chatHidePreview() {
  clearTimeout(chatState.previewTimer);
  if (chatPreview.hidden) return;
  chatPreview.classList.add('is-leaving');
  setTimeout(() => { chatPreview.hidden = true; chatPreview.classList.remove('is-leaving'); }, 220);
}

// On phones the on-screen keyboard can cover a bottom sheet: lift the sheet by the keyboard height.
function chatFitKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport || !chatOverlay) return;
  const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
  chatOverlay.style.setProperty('--chat-kb', `${Math.round(covered)}px`);
}

function chatOpen() {
  if (!chatOverlay || !roomCode) return;
  chatHidePreview();
  chatState.unread = 0;
  chatOverlay.hidden = false;
  chatFitKeyboard();
  chatRender();
  if (window.matchMedia?.('(hover: hover)').matches) chatInput.focus();
}

function chatClose() {
  if (!chatIsOpen()) return;
  chatInput.blur();
  chatOverlay.classList.add('is-leaving');
  setTimeout(() => { chatOverlay.hidden = true; chatOverlay.classList.remove('is-leaving'); }, 200);
}

function chatAdd(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.text !== 'string' || chatState.ids.has(entry.id)) return false;
  chatState.ids.add(entry.id);
  chatState.messages.push({ id: entry.id, from: entry.from, name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || Date.now() });
  if (chatState.messages.length > 100) chatState.ids.delete(chatState.messages.shift().id);
  return true;
}

// Full history when joining or resuming a room.
function chatApplyHistory(history) {
  chatState.messages = [];
  chatState.ids = new Set();
  for (const entry of Array.isArray(history) ? history : []) chatAdd(entry);
  chatState.unread = 0;
  chatRender();
}

function chatReceive(message) {
  const entry = message?.message;
  if (!chatAdd(entry)) return;
  chatState.newId = entry.id;
  const mine = Boolean(localPeerId) && entry.from === localPeerId;
  if (!mine && !chatIsOpen()) { chatState.unread += 1; chatShowPreview(entry); }
  chatRender();
}

function chatReset() {
  chatState.messages = [];
  chatState.ids = new Set();
  chatState.unread = 0;
  if (chatOverlay) { chatOverlay.hidden = true; chatOverlay.classList.remove('is-leaving'); chatPreview.hidden = true; chatInput.value = ''; chatRender(); }
}

function chatSubmit() {
  const text = chatInput.value.trim();
  if (!text) return;
  send({ type: 'chat', text: text.slice(0, CHAT_MAX_LENGTH_CLIENT) });
  chatInput.value = '';
  chatInput.style.height = 'auto';
  chatInput.focus();
}

if (chatOverlay) {
  chatOpenButton.addEventListener('click', chatOpen);
  chatPreview.addEventListener('click', chatOpen);
  chatCloseButton.addEventListener('click', chatClose);
  chatOverlay.querySelector('[data-close-chat]').addEventListener('click', chatClose);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && chatIsOpen()) chatClose(); });
  chatSendButton.addEventListener('click', chatSubmit);
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); chatSubmit(); }
  });
  // The textarea grows with the text, up to a few lines.
  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 110)}px`;
  });
  chatInput.maxLength = CHAT_MAX_LENGTH_CLIENT;
  window.visualViewport?.addEventListener('resize', chatFitKeyboard);
  window.visualViewport?.addEventListener('scroll', chatFitKeyboard);
  // The call bar button (and previews) only make sense inside a call.
  const callScreen = document.getElementById('call-screen');
  if (callScreen) new MutationObserver(() => { if (callScreen.hidden) chatReset(); }).observe(callScreen, { attributes: true, attributeFilter: ['hidden'] });
  chatRender();
}
