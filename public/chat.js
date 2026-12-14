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
const CHAT_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const chatContext = document.getElementById('chat-context');
const chatContextText = document.getElementById('chat-context-text');
const chatContextCancel = document.getElementById('chat-context-cancel');
const chatState = { messages: [], ids: new Set(), unreadIds: new Set(), unread: 0, previewTimer: null, newId: '', highlight: new Set(), highlightTimer: null, below: 0, forceBottom: true, selectedId: '', replyId: '', editingId: '', deleteId: '' };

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

function chatCleanReply(reply) {
  return reply && typeof reply.id === 'string' ? { id: reply.id, name: String(reply.name || ''), text: String(reply.text || '') } : null;
}

function chatCleanPoll(poll) {
  if (!poll || !Array.isArray(poll.options)) return null;
  return { multi: poll.multi === true, options: poll.options.map((option) => ({ text: String(option?.text || ''), votes: Array.isArray(option?.votes) ? option.votes : [] })) };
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

function chatPollBlock(entry) {
  const poll = entry.poll;
  const total = new Set(poll.options.flatMap((option) => option.votes)).size;
  const block = document.createElement('div');
  block.className = 'chat-poll';
  poll.options.forEach((option, index) => {
    const mineVote = option.votes.includes(localPeerId);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `chat-poll-option${mineVote ? ' is-mine' : ''}`;
    button.dataset.vote = String(index);
    const percent = total ? Math.round((option.votes.length / total) * 100) : 0;
    const fill = document.createElement('span');
    fill.className = 'chat-poll-fill';
    fill.style.width = `${percent}%`;
    const label = document.createElement('span');
    label.className = 'chat-poll-label';
    label.textContent = `${mineVote ? '✓ ' : ''}${option.text}`;
    const count = document.createElement('span');
    count.className = 'chat-poll-count';
    count.textContent = String(option.votes.length);
    button.append(fill, label, count);
    block.append(button);
  });
  const info = document.createElement('small');
  info.className = 'chat-poll-info';
  info.textContent = `${t('{n} votes', { n: total })}${poll.multi ? ` · ${t('Several answers allowed')}` : ''}`;
  block.append(info);
  return block;
}

function chatReactionChips(entry) {
  const reactions = entry.reactions || {};
  const emojis = CHAT_REACTIONS.filter((emoji) => reactions[emoji]?.length);
  if (!emojis.length) return null;
  const wrap = document.createElement('div');
  wrap.className = 'chat-reactions';
  for (const emoji of emojis) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `chat-chip${reactions[emoji].includes(localPeerId) ? ' is-mine' : ''}`;
    chip.dataset.react = emoji;
    chip.textContent = `${emoji} ${reactions[emoji].length}`;
    wrap.append(chip);
  }
  return wrap;
}

function chatIsHost() { return typeof roomSettings !== 'undefined' && Boolean(roomSettings) && roomSettings.hostId === localPeerId; }

function chatActionBar(entry, mine) {
  const bar = document.createElement('div');
  bar.className = 'chat-actions';
  const emojis = document.createElement('div');
  emojis.className = 'chat-emoji-row';
  for (const emoji of CHAT_REACTIONS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-emoji';
    button.dataset.react = emoji;
    button.textContent = emoji;
    emojis.append(button);
  }
  bar.append(emojis);
  const row = document.createElement('div');
  row.className = 'chat-action-row';
  const add = (action, label, danger = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `chat-action${danger ? ' is-danger' : ''}`;
    button.dataset.action = action;
    button.textContent = label;
    row.append(button);
  };
  add('reply', t('Reply'));
  if (mine && !entry.poll) add('edit', t('Edit'));
  if (mine || chatIsHost()) add('delete', chatState.deleteId === entry.id ? t('Sure?') : t('Delete'), true);
  bar.append(row);
  return bar;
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
    row.append(head);
    if (entry.replyTo) {
      const quote = document.createElement('button');
      quote.type = 'button';
      quote.className = 'chat-quote';
      quote.dataset.jump = entry.replyTo.id;
      const quoteName = document.createElement('strong');
      quoteName.textContent = entry.replyTo.name;
      const quoteText = document.createElement('span');
      quoteText.textContent = entry.replyTo.text.replace(/\s+/g, ' ');
      quote.append(quoteName, quoteText);
      row.append(quote);
    }
    if (entry.poll) body.classList.add('chat-poll-title');
    row.append(body);
    if (entry.poll) row.append(chatPollBlock(entry));
    if (entry.edited) time.prepend(`${t('edited')} · `);
    const reactions = chatReactionChips(entry);
    if (reactions) row.append(reactions);
    if (chatState.selectedId === entry.id) row.append(chatActionBar(entry, mine));
    chatList.append(row);
    if (chatState.selectedId === entry.id) row.classList.add('is-selected');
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
  chatState.messages.push({ id: entry.id, from: entry.from, name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || Date.now(), avatar: known?.avatar || null, replyTo: chatCleanReply(entry.replyTo), edited: Number(entry.edited) || 0, reactions: entry.reactions && typeof entry.reactions === 'object' ? entry.reactions : null, poll: chatCleanPoll(entry.poll) });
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

// A message was edited or got a reaction: replace it in place (reader keeps their scroll position).
function chatUpdate(entry) {
  if (!entry || typeof entry.id !== 'string') return;
  const current = chatState.messages.find((item) => item.id === entry.id);
  if (!current) return;
  current.text = typeof entry.text === 'string' ? entry.text : current.text;
  current.edited = Number(entry.edited) || 0;
  current.reactions = entry.reactions && typeof entry.reactions === 'object' ? entry.reactions : null;
  if (current.poll) current.poll = chatCleanPoll(entry.poll);
  chatRender();
}

function chatRemove(id) {
  const index = chatState.messages.findIndex((item) => item.id === id);
  if (index < 0) return;
  chatState.messages.splice(index, 1);
  chatState.ids.delete(id);
  chatState.unreadIds.delete(id);
  chatState.unread = chatState.unreadIds.size;
  if (chatState.selectedId === id) chatState.selectedId = '';
  if (chatState.replyId === id) chatState.replyId = '';
  if (chatState.editingId === id) { chatState.editingId = ''; chatInput.value = ''; }
  chatUpdateContext();
  chatRender();
}

function chatUpdateContext() {
  if (!chatContext) return;
  const target = chatState.messages.find((item) => item.id === (chatState.editingId || chatState.replyId));
  chatContext.hidden = !target;
  if (!target) return;
  chatContextText.textContent = chatState.editingId ? t('Editing message') : `${t('Replying to {name}', { name: target.name })}: ${target.text.replace(/\s+/g, ' ')}`;
}

function chatCancelContext() {
  const wasEditing = Boolean(chatState.editingId);
  chatState.replyId = '';
  chatState.editingId = '';
  if (wasEditing) { chatInput.value = ''; chatInput.style.height = 'auto'; }
  chatUpdateContext();
}

function chatHandleListClick(event) {
  const target = event.target;
  if (target.closest('a')) return;
  const row = target.closest('.chat-message');
  const jump = target.closest('[data-jump]');
  if (jump) {
    const original = chatList.querySelector(`.chat-message[data-id="${CSS.escape(jump.dataset.jump)}"]`);
    if (original) {
      original.scrollIntoView({ block: 'center', behavior: 'smooth' });
      original.classList.add('is-flash');
      setTimeout(() => original.classList.remove('is-flash'), 1800);
    }
    return;
  }
  if (!row) return;
  const id = row.dataset.id;
  const vote = target.closest('[data-vote]');
  if (vote) { send({ type: 'chat-vote', id, option: Number(vote.dataset.vote) }); return; }
  const emoji = target.closest('[data-react]')?.dataset.react;
  if (emoji) { send({ type: 'chat-react', id, emoji }); return; }
  const action = target.closest('[data-action]')?.dataset.action;
  const entry = chatState.messages.find((item) => item.id === id);
  if (action && entry) {
    if (action === 'reply') { if (chatState.editingId) { chatInput.value = ''; chatInput.style.height = 'auto'; } chatState.editingId = ''; chatState.replyId = id; chatState.selectedId = ''; chatUpdateContext(); chatRender(); chatInput.focus(); }
    else if (action === 'edit') { chatState.replyId = ''; chatState.editingId = id; chatState.selectedId = ''; chatInput.value = entry.text; chatInput.style.height = 'auto'; chatInput.style.height = `${Math.min(chatInput.scrollHeight, 110)}px`; chatUpdateContext(); chatRender(); chatInput.focus(); }
    else if (action === 'delete') {
      if (chatState.deleteId === id) { chatState.deleteId = ''; chatState.selectedId = ''; send({ type: 'chat-delete', id }); }
      else { chatState.deleteId = id; chatRender(); }
    }
    return;
  }
  if (target.closest('.chat-actions')) return;
  chatState.deleteId = '';
  chatState.selectedId = chatState.selectedId === id ? '' : id;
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
  chatState.selectedId = chatState.replyId = chatState.editingId = chatState.deleteId = '';
  chatUpdateContext();
  if (chatOverlay) { chatOverlay.hidden = true; chatOverlay.classList.remove('is-leaving'); chatPreview.hidden = true; chatInput.value = ''; chatRender(); }
}

function chatSubmit() {
  const text = chatInput.value.trim();
  if (!text) return;
  if (chatState.editingId) {
    send({ type: 'chat-edit', id: chatState.editingId, text: text.slice(0, CHAT_MAX_LENGTH_CLIENT) });
    chatCancelContext();
    chatInput.focus();
    return;
  }
  chatState.forceBottom = true;
  send({ type: 'chat', text: text.slice(0, CHAT_MAX_LENGTH_CLIENT), ...(chatState.replyId ? { replyTo: chatState.replyId } : {}) });
  chatState.replyId = '';
  chatUpdateContext();
  chatInput.value = '';
  chatInput.style.height = 'auto';
  chatInput.focus();
}

// Poll creation form: question, 2-6 options, "several answers" switch.
function chatInitPollForm() {
  const form = document.getElementById('chat-poll-form');
  if (!form) return;
  const question = document.getElementById('chat-poll-question');
  const optionsBox = document.getElementById('chat-poll-options');
  const addButton = document.getElementById('chat-poll-add');
  const multi = document.getElementById('chat-poll-multi');
  const inputs = [];
  for (let index = 0; index < 6; index += 1) {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 80;
    input.autocomplete = 'off';
    input.placeholder = t('Option {n}', { n: index + 1 });
    input.setAttribute('aria-label', input.placeholder);
    input.hidden = index >= 2;
    inputs.push(input);
    optionsBox.append(input);
  }
  const reset = () => {
    question.value = '';
    multi.checked = false;
    inputs.forEach((input, index) => { input.value = ''; input.hidden = index >= 2; });
    addButton.hidden = false;
  };
  const close = () => { form.hidden = true; reset(); };
  document.getElementById('chat-poll-open').addEventListener('click', () => {
    form.hidden = !form.hidden;
    if (!form.hidden) { chatCancelContext(); question.focus(); }
  });
  addButton.addEventListener('click', () => {
    const next = inputs.find((input) => input.hidden);
    if (next) { next.hidden = false; next.focus(); }
    addButton.hidden = !inputs.some((input) => input.hidden);
  });
  document.getElementById('chat-poll-cancel').addEventListener('click', close);
  document.getElementById('chat-poll-create').addEventListener('click', () => {
    const options = inputs.map((input) => input.value.trim()).filter(Boolean);
    if (!question.value.trim() || options.length < 2) { (question.value.trim() ? inputs.find((input) => !input.hidden && !input.value.trim()) : question)?.focus(); return; }
    chatState.forceBottom = true;
    send({ type: 'chat-poll', question: question.value.trim(), options, multi: multi.checked });
    close();
  });
  // Leaving the call or closing the chat discards a half-filled form.
  new MutationObserver(() => { if (chatOverlay.hidden) close(); }).observe(chatOverlay, { attributes: true, attributeFilter: ['hidden'] });
}

if (chatOverlay) {
  chatOpenButton.addEventListener('click', chatOpen);
  chatPreview.addEventListener('click', chatOpen);
  chatCloseButton.addEventListener('click', chatClose);
  chatOverlay.querySelector('[data-close-chat]').addEventListener('click', chatClose);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !chatIsOpen()) return;
    if (chatState.replyId || chatState.editingId) chatCancelContext(); else chatClose();
  });
  chatSendButton.addEventListener('click', chatSubmit);
  chatJump?.addEventListener('click', chatScrollToBottom);
  chatList.addEventListener('click', chatHandleListClick);
  chatContextCancel?.addEventListener('click', chatCancelContext);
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
  chatInitPollForm();
  chatRender();
}
