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
const chatState = { messages: [], ids: new Set(), unreadIds: new Set(), unread: 0, previewTimer: null, newId: '', highlight: new Set(), highlightTimer: null, below: 0, forceBottom: true, selectedId: '', replyId: '', editingId: '', deleteId: '', pinned: true, media: new Map(), upload: null, noticeTimer: null };
const CHAT_FILE_MAX_MB = 8;
const CHAT_IMAGE_MAX_SIDE = 1600;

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

function chatCleanFile(file) {
  if (!file || typeof file.id !== 'string') return null;
  return { id: file.id, name: String(file.name || 'file'), kind: ['image', 'video'].includes(file.kind) ? file.kind : 'file', size: Number(file.size) || 0 };
}

function chatFileUrl(file) {
  return `/api/chat-file/${encodeURIComponent(roomCode)}/${encodeURIComponent(file.id)}`;
}

function chatFormatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function chatPreviewTextOf(entry) {
  return entry.text || (entry.file ? `${entry.file.kind === 'image' ? '🖼' : entry.file.kind === 'video' ? '🎬' : '📎'} ${entry.file.name}` : '');
}

// Media elements are kept per message, so a new message does not reload every picture; a playing video resumes after a redraw.
function chatMediaNode(entry) {
  const file = entry.file;
  let node = chatState.media.get(entry.id);
  if (node) return node;
  const grown = () => { if (chatState.pinned && chatIsOpen()) chatScrollToBottom(); };
  if (file.kind === 'image') {
    node = document.createElement('img');
    node.className = 'chat-image';
    node.alt = file.name;
    node.loading = 'lazy';
    node.decoding = 'async';
    node.src = chatFileUrl(file);
    node.addEventListener('load', grown);
    node.dataset.lightbox = '1';
  } else if (file.kind === 'video') {
    node = document.createElement('video');
    node.className = 'chat-video';
    node.controls = true;
    node.playsInline = true;
    node.preload = 'metadata';
    node.src = chatFileUrl(file);
    node.addEventListener('loadedmetadata', grown);
  } else {
    node = document.createElement('a');
    node.className = 'chat-file';
    node.href = chatFileUrl(file);
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    node.download = file.name;
    const icon = document.createElement('span');
    icon.className = 'chat-file-icon';
    icon.textContent = '📎';
    const info = document.createElement('span');
    info.className = 'chat-file-info';
    const name = document.createElement('strong');
    name.textContent = file.name;
    const size = document.createElement('small');
    size.textContent = chatFormatSize(file.size);
    info.append(name, size);
    node.append(icon, info);
  }
  chatState.media.set(entry.id, node);
  return node;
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
  const resume = [];
  for (const [id, node] of chatState.media) if (node.tagName === 'VIDEO' && !node.paused && !node.ended) resume.push(node);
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
    if (entry.file) row.append(chatMediaNode(entry));
    if (entry.poll) body.classList.add('chat-poll-title');
    if (entry.text || !entry.file) row.append(body);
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
  chatState.pinned = chatNearBottom();
  for (const video of resume) video.play().catch(() => {});
  chatBadge.hidden = chatState.unread === 0;
  chatBadge.textContent = chatState.unread > 9 ? '9+' : String(chatState.unread);
  chatOpenButton.setAttribute('aria-label', chatState.unread > 0 ? `${t('Chat')}: ${t('{n} new', { n: chatState.unread })}` : t('Chat'));
}

// A short banner with the newest message while the chat is closed, so nothing is missed.
function chatShowPreview(entry) {
  clearTimeout(chatState.previewTimer);
  chatPreviewName.textContent = entry.name;
  chatPreviewText.textContent = chatPreviewTextOf(entry).replace(/\s+/g, ' ');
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
  chatState.messages.push({ id: entry.id, from: entry.from, name: String(entry.name || ''), text: entry.text, at: Number(entry.at) || Date.now(), avatar: known?.avatar || null, replyTo: chatCleanReply(entry.replyTo), edited: Number(entry.edited) || 0, reactions: entry.reactions && typeof entry.reactions === 'object' ? entry.reactions : null, poll: chatCleanPoll(entry.poll), file: chatCleanFile(entry.file) });
  if (chatState.messages.length > 100) { const old = chatState.messages.shift(); chatState.ids.delete(old.id); chatState.media.delete(old.id); }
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
  chatState.media.delete(id);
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
  chatContextText.textContent = chatState.editingId ? t('Editing message') : `${t('Replying to {name}', { name: target.name })}: ${chatPreviewTextOf(target).replace(/\s+/g, ' ')}`;
}

function chatCancelContext() {
  const wasEditing = Boolean(chatState.editingId);
  chatState.replyId = '';
  chatState.editingId = '';
  if (wasEditing) { chatInput.value = ''; chatInput.style.height = 'auto'; }
  chatUpdateContext();
}

function chatOpenLightbox(src, alt) {
  const box = document.createElement('div');
  box.className = 'chat-lightbox';
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt || '';
  box.append(img);
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
  box.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(box);
}

function chatHandleListClick(event) {
  const target = event.target;
  if (target.closest('video, .chat-file')) return;
  if (target.dataset?.lightbox) { chatOpenLightbox(target.src, target.alt); return; }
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
  chatState.media.clear();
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

// ---------- sending files: pictures are shrunk first, everything goes over HTTP, then a chat message points to it ----------
function chatShowUpload(text, { error = false, cancelable = false } = {}) {
  const box = document.getElementById('chat-upload');
  if (!box) return;
  clearTimeout(chatState.noticeTimer);
  box.hidden = false;
  box.classList.toggle('is-error', error);
  document.getElementById('chat-upload-text').textContent = text;
  document.getElementById('chat-upload-cancel').hidden = !cancelable;
  if (error) chatState.noticeTimer = setTimeout(chatHideUpload, 4500);
}

function chatHideUpload() {
  const box = document.getElementById('chat-upload');
  if (box) box.hidden = true;
}

function chatUploadError(code) {
  if (code === 'too-big') return t('File is too big (up to {mb} MB)', { mb: CHAT_FILE_MAX_MB });
  if (code === 'storage-full') return t('Room storage is full: delete old files from the chat');
  if (code === 'rate-limited') return t('Too many uploads, wait a minute');
  return t('Could not upload the file');
}

async function chatPrepareFile(file) {
  const result = { blob: file, name: file.name || 'file', type: file.type || 'application/octet-stream' };
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || typeof createImageBitmap !== 'function') return result;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, CHAT_IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 1.5 * 1024 * 1024) { bitmap.close?.(); return result; }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85));
    if (!blob || blob.type !== 'image/webp') {
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    }
    if (blob && (scale < 1 || blob.size < file.size)) {
      const extension = blob.type === 'image/webp' ? 'webp' : 'jpg';
      return { blob, name: `${result.name.replace(/\.[^.]+$/, '')}.${extension}`, type: blob.type };
    }
  } catch { /* unreadable picture: send as it is */ }
  return result;
}

function chatUploadOne(prepared, caption) {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    chatState.upload = request;
    request.open('POST', `/api/chat-file/${encodeURIComponent(roomCode)}`);
    request.setRequestHeader('Content-Type', prepared.type);
    request.setRequestHeader('X-Peer-Id', localPeerId || '');
    request.setRequestHeader('X-Client-Id', clientId || '');
    request.setRequestHeader('X-File-Name', encodeURIComponent(prepared.name));
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) chatShowUpload(t('Uploading {name}… {n}%', { name: prepared.name, n: Math.round((event.loaded / event.total) * 100) }), { cancelable: true });
    };
    request.onload = () => {
      chatState.upload = null;
      let data = null;
      try { data = JSON.parse(request.responseText); } catch { /* not JSON */ }
      if (request.status === 200 && data?.id) {
        chatState.forceBottom = true;
        send({ type: 'chat', text: caption, file: data.id });
        resolve(true);
      } else { chatShowUpload(chatUploadError(data?.error), { error: true }); resolve(false); }
    };
    request.onerror = () => { chatState.upload = null; chatShowUpload(chatUploadError(''), { error: true }); resolve(false); };
    request.onabort = () => { chatState.upload = null; chatHideUpload(); resolve(false); };
    request.send(prepared.blob);
  });
}

async function chatUploadFiles(fileList) {
  const files = Array.from(fileList || []).slice(0, 3);
  if (!files.length || !roomCode || !localPeerId || chatState.upload) return;
  let caption = chatInput.value.trim().slice(0, CHAT_MAX_LENGTH_CLIENT);
  for (const file of files) {
    chatShowUpload(t('Uploading {name}… {n}%', { name: file.name || 'file', n: 0 }), { cancelable: true });
    const prepared = await chatPrepareFile(file);
    if (prepared.blob.size > CHAT_FILE_MAX_MB * 1024 * 1024) { chatShowUpload(chatUploadError('too-big'), { error: true }); return; }
    const ok = await chatUploadOne(prepared, caption);
    if (!ok) return;
    if (caption) { chatInput.value = ''; chatInput.style.height = 'auto'; caption = ''; }
  }
  chatHideUpload();
}

function chatInitUpload() {
  const pick = document.getElementById('chat-attach');
  const input = document.getElementById('chat-file-input');
  if (!pick || !input) return;
  pick.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { const files = Array.from(input.files || []); input.value = ''; void chatUploadFiles(files); });
  document.getElementById('chat-upload-cancel')?.addEventListener('click', () => chatState.upload?.abort());
  // A picture from the clipboard (Ctrl+V) goes the same way.
  chatInput.addEventListener('paste', (event) => {
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) return;
    event.preventDefault();
    void chatUploadFiles(files);
  });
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
  chatList.addEventListener('scroll', () => { chatState.pinned = chatNearBottom(); if (chatState.below && chatNearBottom()) { chatState.below = 0; chatUpdateJump(); } }, { passive: true });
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
  chatInitUpload();
  chatRender();
}
