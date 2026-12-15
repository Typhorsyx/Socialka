// Shared whiteboard: everyone in the room draws on the same slides at once.
// Strokes and objects (shapes, text, stickers) use 0..1 coordinates, so every screen shows the same picture. The server keeps the slides while the room lives.
// The host can present a slide: it follows the host for everyone and is shown behind the call.
'use strict';

const boardOverlay = document.getElementById('board-overlay');
const boardState = { slides: [], index: 0, synced: false, present: null, collapsed: false, color: '#ffffff', width: 0.006, erase: false, mode: 'draw', sticker: '👍', selected: null, drawing: null, counter: 0, armed: '', armTimer: null, pending: [], flushTimer: null };
const BOARD_COLORS = ['#ffffff', '#ffd98e', '#ff9fc7', '#8fe9d2', '#8fd3ff', '#b7a2ff'];
const BOARD_WIDTHS = [0.003, 0.006, 0.014];
const BOARD_STICKERS = ['👍', '❤️', '😂', '🎉', '⭐', '🔥', '❓', '✅', '❌', '💡', '😮', '👀'];
const BOARD_BACKGROUND = '#14122e';
const BOARD_EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
const BOARD_MODES = ['draw', 'select', 'rect', 'ellipse', 'text', 'sticker'];

(() => {
  if (!boardOverlay) return;
  const $ = (id) => document.getElementById(id);
  const stage = $('board-stage');
  const canvas = $('board-canvas');
  const context = canvas.getContext('2d');
  const objectsCanvas = $('board-objects');
  const objectsContext = objectsCanvas.getContext('2d');
  const counter = $('board-counter');
  const prevButton = $('board-prev');
  const nextButton = $('board-next');
  const clearButton = $('board-clear');
  const deleteButton = $('board-delete');
  const eraserButton = $('board-eraser');
  const presentButton = $('board-present');
  const presentingBadge = $('board-presenting');
  const status = $('board-status');
  const colorsBox = $('board-colors');
  const widthsBox = $('board-widths');
  const modesBox = $('board-modes');
  const stickersBox = $('board-stickers');
  const selectionBox = $('board-selection');
  const editButton = $('board-edit');
  const removeButton = $('board-remove');
  const textInput = $('board-text-input');
  const background = $('board-bg');
  const scratch = document.createElement('canvas');
  let canvasWidth = 0;
  let canvasHeight = 0;
  let drag = null;
  let editing = null;
  let objectTimer = null;
  let objectPatch = null;
  let backgroundFrame = 0;

  const slide = () => boardState.slides[boardState.index] || null;
  const isOpen = () => !boardOverlay.hidden;
  const isHost = () => typeof roomSettings !== 'undefined' && Boolean(roomSettings) && roomSettings.hostId === localPeerId;
  const canManage = (item) => Boolean(item) && (isHost() || item.owner === localPeerId);
  const isLocked = () => boardState.present !== null && !isHost();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const selectedObject = () => { const current = slide(); return current && boardState.selected ? current.objects.find((item) => item.id === boardState.selected) || null : null; };

  // ----- drawing (shared by the board and by the call background) -----
  function strokeStyleFor(ctx, width, stroke) {
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = Math.max(1, stroke.width * width * (stroke.erase ? 3 : 1));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  function drawSegment(ctx, width, height, stroke, from) {
    const points = stroke.points;
    if (!points.length) return;
    strokeStyleFor(ctx, width, stroke);
    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(points[0][0] * width, points[0][1] * height, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    const start = Math.max(0, from - 1);
    ctx.moveTo(points[start][0] * width, points[start][1] * height);
    for (let index = start + 1; index < points.length; index += 1) ctx.lineTo(points[index][0] * width, points[index][1] * height);
    ctx.stroke();
  }

  function drawStrokes(ctx, width, height, current) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, width, height);
    if (!current) return;
    for (const stroke of current.strokes) drawSegment(ctx, width, height, stroke, 0);
    ctx.globalCompositeOperation = 'source-over';
  }

  function objectFont(object, height) {
    return object.kind === 'text' ? `700 ${Math.max(6, object.size * height)}px system-ui, "Segoe UI", Roboto, sans-serif` : `${Math.max(6, object.size * height)}px ${BOARD_EMOJI_FONT}`;
  }

  // Box of an object in pixels: { x, y, w, h } (top-left corner).
  function objectBox(ctx, width, height, object) {
    const cx = object.cx * width;
    const cy = object.cy * height;
    if (object.kind === 'rect' || object.kind === 'ellipse') {
      const w = object.w * width;
      const h = object.h * height;
      return { x: cx - w / 2, y: cy - h / 2, w, h };
    }
    if (object.kind === 'text') {
      ctx.font = objectFont(object, height);
      const w = Math.min(ctx.measureText(object.text).width, width * 0.92);
      const h = object.size * height * 1.25;
      return { x: cx - w / 2, y: cy - h / 2, w, h };
    }
    const side = object.size * height * 1.2;
    return { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
  }

  function alpha(hex, value) {
    const number = parseInt(hex.slice(1), 16);
    return `rgba(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255}, ${value})`;
  }

  function drawObject(ctx, width, height, object) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const box = objectBox(ctx, width, height, object);
    if (object.kind === 'rect' || object.kind === 'ellipse') {
      ctx.fillStyle = alpha(object.color, 0.22);
      ctx.strokeStyle = object.color;
      ctx.lineWidth = Math.max(2, width * 0.004);
      ctx.beginPath();
      if (object.kind === 'rect') {
        const radius = Math.min(12, box.w / 4, box.h / 4);
        if (ctx.roundRect) ctx.roundRect(box.x, box.y, box.w, box.h, radius); else ctx.rect(box.x, box.y, box.w, box.h);
      } else {
        ctx.ellipse(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, box.h / 2, 0, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();
    } else if (object.kind === 'text') {
      ctx.font = objectFont(object, height);
      ctx.fillStyle = object.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(object.text, object.cx * width, object.cy * height, width * 0.92);
    } else {
      ctx.font = objectFont(object, height);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(object.emoji, object.cx * width, object.cy * height);
    }
    ctx.restore();
  }

  function drawObjects(ctx, width, height, current) {
    ctx.clearRect(0, 0, width, height);
    if (!current) return;
    for (const object of current.objects) drawObject(ctx, width, height, object);
  }

  function drawSelection(ctx, width, height, object) {
    const box = objectBox(ctx, width, height, object);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    const selectionColor = getComputedStyle(document.documentElement).getPropertyValue('--accent-2').trim() || '#a99bff';
    ctx.strokeStyle = selectionColor;
    ctx.strokeRect(box.x - 4, box.y - 4, box.w + 8, box.h + 8);
    ctx.setLineDash([]);
    ctx.fillStyle = selectionColor;
    ctx.beginPath();
    ctx.arc(box.x + box.w + 4, box.y + box.h + 4, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // The whole slide in one picture: used for the call background.
  function drawSlide(ctx, width, height, current) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = BOARD_BACKGROUND;
    ctx.fillRect(0, 0, width, height);
    if (!current) return;
    for (const object of current.objects) drawObject(ctx, width, height, object);
    scratch.width = width;
    scratch.height = height;
    const layer = scratch.getContext('2d');
    drawStrokes(layer, width, height, current);
    ctx.drawImage(scratch, 0, 0);
  }

  function redrawStrokes() { drawStrokes(context, canvasWidth, canvasHeight, slide()); }

  function redrawObjects() {
    drawObjects(objectsContext, canvasWidth, canvasHeight, slide());
    const object = selectedObject();
    if (object && boardState.mode === 'select' && canManage(object)) drawSelection(objectsContext, canvasWidth, canvasHeight, object);
  }

  function redraw() { redrawStrokes(); redrawObjects(); }

  function resize() {
    const rect = stage.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvasWidth = Math.max(1, Math.round(rect.width));
    canvasHeight = Math.max(1, Math.round(rect.height));
    for (const [element, ctx] of [[canvas, context], [objectsCanvas, objectsContext]]) {
      element.width = Math.round(canvasWidth * ratio);
      element.height = Math.round(canvasHeight * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    redraw();
  }

  // ----- the presented slide behind the call -----
  function renderBackground() {
    if (!background) return;
    const shown = boardState.present !== null && boardState.synced ? boardState.slides.find((item) => item.id === boardState.present) : null;
    if (!shown || boardState.collapsed) return;
    const rect = background.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(rect.width * ratio));
    const height = Math.round(width * 9 / 16);
    if (background.width !== width || background.height !== height) { background.width = width; background.height = height; }
    const ctx = background.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawSlide(ctx, width, height, shown);
  }

  // The presented slide is a card on the call screen: everyone sees it while the host presents; it can be collapsed or opened big.
  function updateBar() {
    const view = $('board-view');
    if (!view) return;
    const on = boardState.present !== null;
    view.hidden = !on;
    if (!on) return;
    view.classList.toggle('is-collapsed', boardState.collapsed);
    $('board-view-title').textContent = isHost() ? t('Presenting: you show your slide to everyone') : t("Presenting: the host's slide");
    $('board-view-stop').hidden = !isHost();
    const collapse = $('board-view-collapse');
    collapse.textContent = boardState.collapsed ? '▸' : '▾';
    collapse.setAttribute('aria-expanded', String(!boardState.collapsed));
    collapse.setAttribute('aria-label', boardState.collapsed ? t('Expand') : t('Collapse'));
  }

  function scheduleBackground() {
    updateBar();
    if (!background || backgroundFrame || boardState.present === null) return;
    backgroundFrame = requestAnimationFrame(() => { backgroundFrame = 0; renderBackground(); });
  }

  function say(text) {
    clearTimeout(boardState.armTimer);
    status.textContent = text;
    status.hidden = !text;
    if (text) boardState.armTimer = setTimeout(() => { status.hidden = true; }, 3500);
  }

  function updateUi() {
    const total = boardState.slides.length;
    const locked = isLocked();
    counter.textContent = total ? `${boardState.index + 1} / ${total}` : '…';
    prevButton.disabled = locked || boardState.index <= 0;
    nextButton.disabled = locked || boardState.index >= total - 1;
    const current = slide();
    clearButton.hidden = !canManage(current);
    deleteButton.hidden = !canManage(current) || total <= 1;
    clearButton.textContent = boardState.armed === 'clear' ? t('Sure?') : t('Clear');
    deleteButton.textContent = boardState.armed === 'delete' ? t('Sure?') : t('Delete slide');
    clearButton.classList.toggle('is-armed', boardState.armed === 'clear');
    deleteButton.classList.toggle('is-armed', boardState.armed === 'delete');
    eraserButton.setAttribute('aria-pressed', String(boardState.erase));
    eraserButton.classList.toggle('is-on', boardState.erase);
    for (const swatch of colorsBox.children) swatch.classList.toggle('is-on', !boardState.erase && swatch.dataset.color === boardState.color);
    for (const dot of widthsBox.children) dot.classList.toggle('is-on', Number(dot.dataset.width) === boardState.width);
    for (const button of modesBox.children) button.classList.toggle('is-on', button.dataset.mode === boardState.mode && !(boardState.mode === 'draw' && boardState.erase));
    stickersBox.hidden = boardState.mode !== 'sticker';
    for (const button of stickersBox.children) button.classList.toggle('is-on', button.dataset.emoji === boardState.sticker);
    const object = selectedObject();
    const showSelection = Boolean(object) && boardState.mode === 'select' && canManage(object);
    selectionBox.hidden = !showSelection;
    editButton.hidden = !showSelection || object.kind !== 'text';
    presentButton.hidden = !isHost();
    presentButton.textContent = boardState.present !== null ? t('Stop presenting') : t('Present');
    presentButton.classList.toggle('is-on', boardState.present !== null);
    presentingBadge.hidden = boardState.present === null;
    canvas.dataset.mode = boardState.mode;
  }

  function arm(kind) {
    boardState.armed = kind;
    clearTimeout(boardState.armTimer);
    boardState.armTimer = setTimeout(() => { boardState.armed = ''; updateUi(); }, 2500);
    updateUi();
  }

  function sendPresent() {
    const current = slide();
    if (isHost() && current) send({ type: 'board-present', on: true, slide: current.id });
  }

  function go(delta) {
    if (isLocked()) return;
    const next = Math.min(boardState.slides.length - 1, Math.max(0, boardState.index + delta));
    if (next === boardState.index) return;
    boardState.index = next;
    boardState.armed = '';
    boardState.selected = null;
    closeEditor(false);
    if (boardState.present !== null) sendPresent();
    updateUi();
    redraw();
  }

  function setMode(mode) {
    if (!BOARD_MODES.includes(mode)) return;
    closeEditor(false);
    boardState.mode = mode;
    if (mode !== 'draw') boardState.erase = false;
    if (mode !== 'select') boardState.selected = null;
    updateUi();
    redrawObjects();
  }

  // ----- drawing -----
  function pointFrom(event) {
    const rect = canvas.getBoundingClientRect();
    return [Math.round(clamp((event.clientX - rect.left) / rect.width, 0, 1) * 10000) / 10000, Math.round(clamp((event.clientY - rect.top) / rect.height, 0, 1) * 10000) / 10000];
  }

  function flush() {
    clearTimeout(boardState.flushTimer);
    boardState.flushTimer = null;
    const stroke = boardState.drawing;
    if (!stroke || !boardState.pending.length) return;
    const current = slide();
    if (!current) return;
    while (boardState.pending.length) {
      send({ type: 'board-stroke', slide: current.id, id: stroke.id, color: stroke.color, width: stroke.width, erase: stroke.erase, points: boardState.pending.splice(0, 60) });
    }
  }

  function startStroke(event) {
    const current = slide();
    if (!current || !boardState.synced || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    boardState.counter += 1;
    const point = pointFrom(event);
    const stroke = { id: `${String(localPeerId || 'me').slice(0, 8)}-${Date.now().toString(36)}${boardState.counter}`, peerId: localPeerId, color: boardState.color, width: boardState.width, erase: boardState.erase, points: [point] };
    current.strokes.push(stroke);
    boardState.drawing = stroke;
    boardState.pending = [point];
    drawSegment(context, canvasWidth, canvasHeight, stroke, 0);
    boardState.flushTimer = setTimeout(flush, 50);
    scheduleBackground();
  }

  function moveStroke(event) {
    const stroke = boardState.drawing;
    if (!stroke) return;
    event.preventDefault();
    const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
    for (const item of events.length ? events : [event]) {
      const point = pointFrom(item);
      const last = stroke.points[stroke.points.length - 1];
      if (Math.abs(point[0] - last[0]) < 0.0006 && Math.abs(point[1] - last[1]) < 0.0006) continue;
      if (stroke.points.length >= 2500) break;
      stroke.points.push(point);
      boardState.pending.push(point);
      drawSegment(context, canvasWidth, canvasHeight, stroke, stroke.points.length - 1);
    }
    if (!boardState.flushTimer) boardState.flushTimer = setTimeout(flush, 50);
    scheduleBackground();
  }

  function endStroke() {
    if (!boardState.drawing) return;
    flush();
    boardState.drawing = null;
  }

  // ----- objects -----
  function newObjectId() {
    boardState.counter += 1;
    return `${String(localPeerId || 'me').slice(0, 8)}-${Date.now().toString(36)}${boardState.counter}`;
  }

  function cleanLocal(object) {
    object.cx = clamp(object.cx, 0, 1);
    object.cy = clamp(object.cy, 0, 1);
    if (object.kind === 'rect' || object.kind === 'ellipse') { object.w = clamp(object.w, 0.03, 1); object.h = clamp(object.h, 0.03, 1); }
    else if (object.kind === 'text') object.size = clamp(object.size, 0.03, 0.25);
    else object.size = clamp(object.size, 0.05, 0.4);
  }

  function addObject(object) {
    const current = slide();
    if (!current || !boardState.synced) return;
    cleanLocal(object);
    object.id = newObjectId();
    object.owner = localPeerId;
    current.objects.push(object);
    send({ type: 'board-object-add', slide: current.id, object });
    boardState.mode = 'select';
    boardState.selected = object.id;
    updateUi();
    redrawObjects();
    scheduleBackground();
  }

  function queueUpdate(id, patch, now = false) {
    objectPatch = { id, patch: { ...(objectPatch && objectPatch.id === id ? objectPatch.patch : {}), ...patch } };
    if (now) return flushUpdate();
    if (!objectTimer) objectTimer = setTimeout(flushUpdate, 80);
  }

  function flushUpdate() {
    clearTimeout(objectTimer);
    objectTimer = null;
    const current = slide();
    if (objectPatch && current) send({ type: 'board-object-update', slide: current.id, id: objectPatch.id, patch: objectPatch.patch });
    objectPatch = null;
  }

  function changeObject(object, patch, now = false) {
    Object.assign(object, patch);
    cleanLocal(object);
    const sent = {};
    for (const key of Object.keys(patch)) sent[key] = object[key];
    queueUpdate(object.id, sent, now);
    redrawObjects();
    scheduleBackground();
  }

  function removeSelected() {
    const current = slide();
    const object = selectedObject();
    if (!current || !object || !canManage(object)) return;
    flushUpdate();
    current.objects = current.objects.filter((item) => item.id !== object.id);
    boardState.selected = null;
    send({ type: 'board-object-remove', slide: current.id, id: object.id });
    updateUi();
    redrawObjects();
    scheduleBackground();
  }

  function localPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function hitObject(x, y) {
    const current = slide();
    if (!current) return null;
    for (let index = current.objects.length - 1; index >= 0; index -= 1) {
      const object = current.objects[index];
      if (!canManage(object)) continue;
      const box = objectBox(objectsContext, canvasWidth, canvasHeight, object);
      if (x >= box.x - 6 && x <= box.x + box.w + 6 && y >= box.y - 6 && y <= box.y + box.h + 6) return object;
    }
    return null;
  }

  function selectDown(event) {
    if (!boardState.synced || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const [x, y] = localPoint(event);
    const selected = selectedObject();
    if (selected && canManage(selected)) {
      const box = objectBox(objectsContext, canvasWidth, canvasHeight, selected);
      if (Math.hypot(x - (box.x + box.w + 4), y - (box.y + box.h + 4)) <= 18) {
        event.preventDefault();
        canvas.setPointerCapture?.(event.pointerId);
        drag = { type: 'resize', object: selected, box };
        return;
      }
    }
    const hit = hitObject(x, y);
    boardState.selected = hit ? hit.id : null;
    if (hit) {
      event.preventDefault();
      canvas.setPointerCapture?.(event.pointerId);
      drag = { type: 'move', object: hit, dx: x - hit.cx * canvasWidth, dy: y - hit.cy * canvasHeight };
    }
    updateUi();
    redrawObjects();
  }

  function selectMove(event) {
    if (!drag) return;
    event.preventDefault();
    const [x, y] = localPoint(event);
    const object = drag.object;
    if (drag.type === 'move') {
      changeObject(object, { cx: (x - drag.dx) / canvasWidth, cy: (y - drag.dy) / canvasHeight });
      return;
    }
    const box = drag.box;
    const nextH = Math.max(12, y - box.y);
    if (object.kind === 'rect' || object.kind === 'ellipse') {
      const nextW = Math.max(12, x - box.x);
      changeObject(object, { w: nextW / canvasWidth, h: nextH / canvasHeight, cx: (box.x + nextW / 2) / canvasWidth, cy: (box.y + nextH / 2) / canvasHeight });
    } else if (object.kind === 'text') {
      const nextW = box.w * nextH / box.h;
      changeObject(object, { size: nextH / (canvasHeight * 1.25), cx: (box.x + nextW / 2) / canvasWidth, cy: (box.y + nextH / 2) / canvasHeight });
    } else {
      changeObject(object, { size: nextH / (canvasHeight * 1.2), cx: (box.x + nextH / 2) / canvasWidth, cy: (box.y + nextH / 2) / canvasHeight });
    }
  }

  function selectUp() {
    if (!drag) return;
    drag = null;
    if (objectPatch) flushUpdate();
  }

  // Tap on the board with a shape, text or sticker tool: put it there.
  function placeAt(event) {
    if (!boardState.synced || !['rect', 'ellipse', 'text', 'sticker'].includes(boardState.mode)) return;
    const [cx, cy] = pointFrom(event);
    if (boardState.mode === 'text') return openEditor({ id: null, cx, cy });
    if (boardState.mode === 'sticker') return addObject({ kind: 'sticker', cx, cy, emoji: boardState.sticker, size: 0.14, color: '#ffffff' });
    addObject({ kind: boardState.mode, cx, cy, w: 0.2, h: 0.14, color: boardState.color });
  }

  // ----- text editor (one small input on top of the board) -----
  function openEditor(target) {
    const object = target.id ? selectedObject() : null;
    const size = object ? object.size : 0.08;
    editing = { id: target.id, cx: target.cx, cy: target.cy, size, color: object ? object.color : boardState.color, done: false };
    textInput.value = object ? object.text : '';
    textInput.style.left = `${editing.cx * 100}%`;
    textInput.style.top = `${editing.cy * 100}%`;
    textInput.style.fontSize = `${Math.max(14, size * canvasHeight)}px`;
    textInput.style.color = editing.color;
    textInput.hidden = false;
    setTimeout(() => { textInput.focus(); textInput.select(); }, 0);
  }

  function closeEditor(commit) {
    if (!editing || editing.done) return;
    editing.done = true;
    const target = editing;
    editing = null;
    const text = textInput.value.replace(/\s+/g, ' ').trim().slice(0, 80);
    textInput.hidden = true;
    textInput.value = '';
    if (!commit || !text) return;
    if (target.id) {
      const object = selectedObject();
      if (object && object.id === target.id && canManage(object)) changeObject(object, { text }, true);
    } else {
      addObject({ kind: 'text', cx: target.cx, cy: target.cy, text, size: target.size, color: target.color });
    }
  }

  // ----- events from the server -----
  function followPresenter() {
    const at = boardState.slides.findIndex((item) => item.id === boardState.present);
    if (at >= 0) boardState.index = at;
  }

  window.boardReceive = (message) => {
    if (message.type === 'board-state') {
      boardState.slides = (Array.isArray(message.slides) ? message.slides : []).map(boardCleanSlide);
      boardState.synced = true;
      boardState.present = typeof message.present === 'string' ? message.present : null;
      boardState.index = Math.min(boardState.index, Math.max(0, boardState.slides.length - 1));
      if (boardState.present !== null) followPresenter();
      if (isOpen()) { updateUi(); redraw(); }
      scheduleBackground();
      return;
    }
    if (message.type === 'board-activity') {
      if (!isOpen() && typeof showRoomToast === 'function') showRoomToast(t('{name} is drawing on the whiteboard', { name: String(message.name || '') }));
      return;
    }
    if (message.type === 'board-present') {
      const before = boardState.present;
      boardState.present = typeof message.slide === 'string' && message.slide ? message.slide : null;
      if (boardState.present === null) {
        if (before !== null && !isHost() && typeof showRoomToast === 'function') showRoomToast(t('Presentation ended'));
        if (!isOpen()) boardState.synced = false;
      } else {
        if (!boardState.synced || message.quiet) send({ type: 'board-sync' });
        if (before === null) boardState.collapsed = false;
        if (before === null && !message.quiet && message.by !== localPeerId && typeof showRoomToast === 'function' && !isOpen()) showRoomToast(t('{name} is presenting the board', { name: String(roomSettings?.hostName || '') }));
        if (message.by !== localPeerId) {
          followPresenter();
          boardState.selected = null;
          closeEditor(false);
        }
      }
      if (isOpen()) { updateUi(); redraw(); }
      scheduleBackground();
      return;
    }
    if (!boardState.synced) return;
    if (message.type === 'board-stroke') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target || !message.stroke || !Array.isArray(message.points)) return;
      let stroke = target.strokes.find((item) => item.id === message.stroke.id);
      if (!stroke) { stroke = { ...message.stroke, points: [] }; target.strokes.push(stroke); }
      const from = stroke.points.length;
      stroke.points.push(...message.points);
      if (isOpen() && target === slide()) drawSegment(context, canvasWidth, canvasHeight, stroke, from);
    } else if (message.type === 'board-stroke-remove') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target) return;
      target.strokes = target.strokes.filter((item) => item.id !== message.id);
      if (isOpen() && target === slide()) redrawStrokes();
    } else if (message.type === 'board-object') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      const object = boardCleanObject(message.object);
      if (!target || !object) return;
      if (drag && drag.object.id === object.id) return;
      const at = target.objects.findIndex((item) => item.id === object.id);
      if (at >= 0) target.objects[at] = object; else target.objects.push(object);
      if (isOpen() && target === slide()) { updateUi(); redrawObjects(); }
    } else if (message.type === 'board-object-remove') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target) return;
      target.objects = target.objects.filter((item) => item.id !== message.id);
      if (boardState.selected === message.id) boardState.selected = null;
      if (isOpen() && target === slide()) { updateUi(); redrawObjects(); }
    } else if (message.type === 'board-clear') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target) return;
      target.strokes = [];
      target.objects = [];
      if (boardState.drawing && target === slide()) boardState.drawing = null;
      if (target === slide()) { boardState.selected = null; drag = null; }
      if (isOpen() && target === slide()) { updateUi(); redraw(); }
    } else if (message.type === 'board-slide') {
      boardState.slides.push(boardCleanSlide(message.slide));
      if (message.by === localPeerId && !isLocked()) { boardState.index = boardState.slides.length - 1; boardState.selected = null; if (boardState.present !== null) sendPresent(); }
      if (isOpen()) { updateUi(); redraw(); }
    } else if (message.type === 'board-slide-remove') {
      const removedAt = boardState.slides.findIndex((item) => item.id === message.id);
      if (removedAt < 0) return;
      boardState.slides.splice(removedAt, 1);
      if (removedAt < boardState.index) boardState.index -= 1;
      boardState.index = Math.min(boardState.index, Math.max(0, boardState.slides.length - 1));
      boardState.selected = null;
      if (isOpen()) { updateUi(); redraw(); }
    }
    scheduleBackground();
  };

  function boardCleanObject(item) {
    if (!item || typeof item.id !== 'string' || !['rect', 'ellipse', 'text', 'sticker'].includes(item.kind)) return null;
    const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
    const object = { id: item.id, owner: item.owner || null, kind: item.kind, cx: clamp(num(item.cx, 0.5), 0, 1), cy: clamp(num(item.cy, 0.5), 0, 1), color: /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : '#ffffff' };
    if (item.kind === 'rect' || item.kind === 'ellipse') { object.w = clamp(num(item.w, 0.2), 0.03, 1); object.h = clamp(num(item.h, 0.14), 0.03, 1); }
    else if (item.kind === 'text') { object.text = String(item.text || '').slice(0, 80); object.size = clamp(num(item.size, 0.08), 0.03, 0.25); if (!object.text) return null; }
    else { object.emoji = String(item.emoji || '').slice(0, 16); object.size = clamp(num(item.size, 0.14), 0.05, 0.4); if (!object.emoji) return null; }
    return object;
  }

  function boardCleanSlide(item) {
    return {
      id: String(item?.id || ''),
      owner: item?.owner || null,
      strokes: Array.isArray(item?.strokes) ? item.strokes.filter((stroke) => stroke && Array.isArray(stroke.points)) : [],
      objects: Array.isArray(item?.objects) ? item.objects.map(boardCleanObject).filter(Boolean) : []
    };
  }

  window.boardError = (code) => {
    if (code !== 'board-full') return;
    say(t('The board is full: clear a slide or remove one.'));
    // our last object was refused: take the real state from the server
    if (boardState.synced) send({ type: 'board-sync' });
  };

  function open() {
    if (!roomCode) return;
    boardOverlay.hidden = false;
    if (boardState.present === null) boardState.synced = false;
    send({ type: 'board-sync' });
    updateUi();
    resize();
  }

  window.boardClose = () => {
    if (boardOverlay.hidden) return;
    endStroke();
    selectUp();
    closeEditor(false);
    boardOverlay.hidden = true;
    if (boardState.present === null) boardState.synced = false;
  };

  window.boardReset = () => {
    boardOverlay.hidden = true;
    clearTimeout(objectTimer);
    objectTimer = null;
    objectPatch = null;
    drag = null;
    editing = null;
    textInput.hidden = true;
    Object.assign(boardState, { slides: [], index: 0, synced: false, present: null, mode: 'draw', selected: null, drawing: null, pending: [], armed: '' });
    boardState.collapsed = false;
    updateBar();
  };

  window.boardOpen = open;
  $('board-view-open')?.addEventListener('click', open);
  $('board-view-stop')?.addEventListener('click', () => { if (isHost()) send({ type: 'board-present', on: false }); });
  $('board-view-collapse')?.addEventListener('click', () => { boardState.collapsed = !boardState.collapsed; updateBar(); scheduleBackground(); });
  background?.addEventListener('click', open);
  background?.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });

  // ----- build the toolbar -----
  for (const color of BOARD_COLORS) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'board-swatch';
    swatch.dataset.color = color;
    swatch.style.setProperty('--swatch', color);
    swatch.setAttribute('aria-label', color);
    swatch.addEventListener('click', () => {
      boardState.color = color;
      boardState.erase = false;
      const object = selectedObject();
      if (object && canManage(object) && object.kind !== 'sticker') changeObject(object, { color }, true);
      updateUi();
    });
    colorsBox.append(swatch);
  }
  for (const width of BOARD_WIDTHS) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'board-width';
    dot.dataset.width = String(width);
    dot.setAttribute('aria-label', String(Math.round(width * 1000)));
    const mark = document.createElement('span');
    mark.style.setProperty('--size', `${Math.round(width * 1000) + 3}px`);
    dot.append(mark);
    dot.addEventListener('click', () => { boardState.width = width; updateUi(); });
    widthsBox.append(dot);
  }
  for (const emoji of BOARD_STICKERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'board-sticker';
    button.dataset.emoji = emoji;
    button.textContent = emoji;
    button.addEventListener('click', () => { boardState.sticker = emoji; updateUi(); });
    stickersBox.append(button);
  }
  for (const button of modesBox.children) button.addEventListener('click', () => setMode(button.dataset.mode));
  eraserButton.addEventListener('click', () => {
    if (boardState.mode !== 'draw') setMode('draw');
    boardState.erase = !boardState.erase;
    updateUi();
  });
  prevButton.addEventListener('click', () => go(-1));
  nextButton.addEventListener('click', () => go(1));
  $('board-add').addEventListener('click', () => send({ type: 'board-slide-add' }));
  $('board-undo').addEventListener('click', () => { const current = slide(); if (current) send({ type: 'board-undo', slide: current.id }); });
  clearButton.addEventListener('click', () => { const current = slide(); if (!current) return; if (boardState.armed !== 'clear') return arm('clear'); boardState.armed = ''; send({ type: 'board-clear', slide: current.id }); updateUi(); });
  deleteButton.addEventListener('click', () => { const current = slide(); if (!current) return; if (boardState.armed !== 'delete') return arm('delete'); boardState.armed = ''; send({ type: 'board-slide-remove', slide: current.id }); updateUi(); });
  presentButton.addEventListener('click', () => { if (boardState.present !== null) send({ type: 'board-present', on: false }); else sendPresent(); });
  editButton.addEventListener('click', () => { const object = selectedObject(); if (object && object.kind === 'text') openEditor({ id: object.id, cx: object.cx, cy: object.cy }); });
  removeButton.addEventListener('click', removeSelected);
  $('board-close').addEventListener('click', window.boardClose);
  textInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); closeEditor(true); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeEditor(false); }
  });
  textInput.addEventListener('blur', () => closeEditor(true));
  canvas.addEventListener('pointerdown', (event) => { if (boardState.mode === 'draw') startStroke(event); else if (boardState.mode === 'select') selectDown(event); });
  canvas.addEventListener('pointermove', (event) => { if (boardState.mode === 'draw') moveStroke(event); else selectMove(event); });
  canvas.addEventListener('pointerup', () => { endStroke(); selectUp(); });
  canvas.addEventListener('pointercancel', () => { endStroke(); selectUp(); });
  canvas.addEventListener('click', placeAt);
  canvas.addEventListener('dblclick', (event) => {
    if (boardState.mode !== 'select') return;
    const [x, y] = localPoint(event);
    const hit = hitObject(x, y);
    if (hit && hit.kind === 'text') { boardState.selected = hit.id; updateUi(); redrawObjects(); openEditor({ id: hit.id, cx: hit.cx, cy: hit.cy }); }
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  new ResizeObserver(() => { if (isOpen()) resize(); }).observe(stage);
  if (background) new ResizeObserver(() => scheduleBackground()).observe(background);
  document.addEventListener('keydown', (event) => {
    if (!isOpen()) return;
    if (event.key === 'Escape') { event.stopPropagation(); window.boardClose(); return; }
    if ((event.key === 'Delete' || event.key === 'Backspace') && boardState.mode === 'select' && selectedObject() && document.activeElement !== textInput) { event.preventDefault(); removeSelected(); }
  }, true);
  $('board-button')?.addEventListener('click', open);
  updateUi();
})();
