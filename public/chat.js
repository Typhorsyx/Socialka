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

const chatJump = document.getElementById('chat-jump');
const CHAT_NEAR_BOTTOM_PX = 80;
const CHAT_HIGHLIGHT_MS = 3500;
const chatState = { messages: [], ids: new Set(), unreadIds: new Set(), unread: 0, previewTimer: null, newId: '', highlight: new Set(), highlightTimer: null, below: 0, forceBottom: true };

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

function chatNearBottom() {
  return chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < CHAT_NEAR_BOTTOM_PX;
}

function chatScrollToBottom() {
  chatList.scrollTop = chatList.scrollHeight;
  chatState.below = 0;
  chatUpdateJump();
}

function chatUpdateJump() {
  if (!chatJump) return;
  chatJump.hidden = chatState.below === 0;
  chatJump.textContent = `↓ ${t('{n} new', { n: chatState.below })}`;
}

// Author colour: the same person always gets the same one.
function chatHue(id) {
  let hash = 0;
  for (const char of String(id || '')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 4;
}

function chatMakeAvatar(entry) {
  const avatar = document.createElement('span');
  avatar.className = `chat-avatar hue-${chatHue(entry.from)}`;
  avatar.setAttribute('aria-hidden', 'true');
  const src = entry.avatar && typeof roomCode === 'string' && roomCode && window.SocialkaAvatar ? window.SocialkaAvatar.roomUrl(roomCode, entry.from, entry.avatar) : '';
  if (window.SocialkaAvatar) window.SocialkaAvatar.fillSrc(avatar, src, entry.name);
  else avatar.textContent = (Array.from(entry.name.trim())[0] || '?').toUpperCase();
  return avatar;
}

function chatRender() {
  if (!chatOverlay) return;
  // Keep the reader's place: jump down only for own messages, on open, or when already at the bottom.
  const stickToBottom = chatState.forceBottom || chatNearBottom();
  const previousTop = chatList.scrollTop;
  chatList.replaceChildren();
  if (!chatState.messages.length) {
    const empty = document.createElement('p');
    empty.className = 'chat-empty';
    empty.textContent = t('No messages yet. Messages are kept only while the room exists.');
    chatList.append(empty);
  }
  let firstHighlighted = null;
  for (const entry of chatState.messages) {
    const mine = Boolean(localPeerId) && entry.from === localPeerId;
    const row = document.createElement('div');
    row.className = `chat-message${mine ? ' is-mine' : ''}${entry.id === chatState.newId ? ' is-new' : ''}${chatState.highlight.has(entry.id) ? ' is-unread' : ''}`;
    row.dataset.id = entry.id;
    const head = document.createElement('div');
    head.className = 'chat-head';
    const author = document.createElement('span');
    author.className = `chat-author hue-${chatHue(entry.from)}`;
    author.textContent = mine ? t('You') : entry.name;
    const time = document.createElement('small');
    time.className = 'chat-time';
    time.textContent = chatFormatTime(entry.at);
    head.append(chatMakeAvatar(entry), author, time);
    const body = document.createElement('div');
    body.className = 'chat-text';
    chatAppendText(body, entry.text);
    row.append(head, body);
    chatList.append(row);
    if (!firstHighlighted && chatState.highlight.has(entry.id)) firstHighlighted = row;
  }
  chatState.newId = '';
  if (chatState.forceBottom && firstHighlighted) {
    // Opening with unread messages: start at the first one, like messengers do.
    chatList.scrollTop = Math.max(0, firstHighlighted.offsetTop - 8);
    chatState.below = 0;
    chatUpdateJump();
  } else if (stickToBottom) chatScrollToBottom();
  else { chatList.scrollTop = previousTop; chatUpdateJump(); }
  chatState.forceBottom = false;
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
  chatState.highlight = new Set(chatState.unreadIds);
  chatState.unreadIds = new Set();
  chatState.unread = 0;
  chatState.below = 0;
  chatState.forceBottom = true;
  chatOverlay.hidden = false;
  chatFitKeyboard();
  chatRender();
  // The "new" highlight fades out after a few seconds.
  clearTimeout(chatState.highlightTimer);
  if (chatState.highlight.size) chatState.highlightTimer = setTimeout(() => {
    chatState.highlight = new Set();
    for (const row of chatList.querySelectorAll('.chat-message.is-unread')) row.classList.remove('is-unread');
  }, CHAT_HIGHLIGHT_MS);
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
  const known = typeof participants !== 'undefined' ? participants.get(entry.from) : null;
  chatState.messages.push({ id: entry.id, from: entry.from, name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || Date.now(), avatar: known?.avatar || null });
  if (chatState.messages.length > 100) chatState.ids.delete(chatState.messages.shift().id);
  return true;
}

// Full history when joining or resuming a room.
function chatApplyHistory(history) {
  chatState.messages = [];
  chatState.ids = new Set();
  for (const entry of Array.isArray(history) ? history : []) chatAdd(entry);
  chatState.unread = 0;
  chatState.unreadIds = new Set();
  chatState.forceBottom = true;
  chatRender();
}

function chatReceive(message) {
  const entry = message?.message;
  if (!chatAdd(entry)) return;
  chatState.newId = entry.id;
  const mine = Boolean(localPeerId) && entry.from === localPeerId;
  if (mine) chatState.forceBottom = true; // own message always shows at the bottom
  else if (!chatIsOpen()) { chatState.unreadIds.add(entry.id); chatState.unread = chatState.unreadIds.size; chatShowPreview(entry); }
  else if (!chatNearBottom()) chatState.below += 1; // reading older messages: do not yank the view, show a button
  chatRender();
}

function chatReset() {
  chatState.messages = [];
  chatState.ids = new Set();
  chatState.unread = 0;
  chatState.unreadIds = new Set();
  chatState.highlight = new Set();
  chatState.below = 0;
  chatState.forceBottom = true;
  if (chatOverlay) { chatOverlay.hidden = true; chatOverlay.classList.remove('is-leaving'); chatPreview.hidden = true; chatInput.value = ''; chatRender(); }
}

function chatSubmit() {
  const text = chatInput.value.trim();
  if (!text) return;
  chatState.forceBottom = true;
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
  chatJump?.addEventListener('click', chatScrollToBottom);
  chatList.addEventListener('scroll', () => { if (chatState.below && chatNearBottom()) { chatState.below = 0; chatUpdateJump(); } }, { passive: true });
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
