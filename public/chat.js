// Stage 9: room chat. Messages live on the server only while the room is alive (the last 100).
// Classic script loaded after app.js; shares its globals (send, localPeerId, roomCode, ...).
'use strict';

const chatPanel = document.getElementById('chat-panel');
const chatSummaryStatus = document.getElementById('chat-summary-status');
const chatList = document.getElementById('chat-list');
const chatInput = document.getElementById('chat-input');
const chatSendButton = document.getElementById('chat-send');
const CHAT_MAX_LENGTH_CLIENT = 500;

const chatState = { messages: [], ids: new Set(), unread: 0 };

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

function chatRender() {
  if (!chatPanel) return;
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
    row.className = `chat-message${mine ? ' is-mine' : ''}`;
    const head = document.createElement('small');
    head.className = 'chat-meta';
    head.textContent = `${mine ? t('You') : entry.name} · ${chatFormatTime(entry.at)}`;
    const body = document.createElement('div');
    body.className = 'chat-text';
    chatAppendText(body, entry.text);
    row.append(head, body);
    chatList.append(row);
  }
  chatList.scrollTop = chatList.scrollHeight;
  chatSummaryStatus.textContent = chatState.unread > 0 ? t('{n} new', { n: chatState.unread }) : '';
  chatSummaryStatus.classList.toggle('has-unread', chatState.unread > 0);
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
  const mine = Boolean(localPeerId) && entry.from === localPeerId;
  if (!mine && !chatPanel.open) chatState.unread += 1;
  chatRender();
}

function chatReset() {
  chatState.messages = [];
  chatState.ids = new Set();
  chatState.unread = 0;
  if (chatPanel) { chatPanel.open = false; chatInput.value = ''; chatRender(); }
}

function chatSubmit() {
  const text = chatInput.value.trim();
  if (!text) return;
  send({ type: 'chat', text: text.slice(0, CHAT_MAX_LENGTH_CLIENT) });
  chatInput.value = '';
  chatInput.focus();
}

if (chatPanel) {
  chatPanel.addEventListener('toggle', () => {
    if (chatPanel.open) { chatState.unread = 0; chatRender(); }
  });
  chatSendButton.addEventListener('click', chatSubmit);
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); chatSubmit(); }
  });
  chatInput.maxLength = CHAT_MAX_LENGTH_CLIENT;
  chatRender();
}
