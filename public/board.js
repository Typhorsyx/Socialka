// Shared whiteboard: everyone in the room draws on the same slides at once.
// Strokes use 0..1 coordinates, so every screen shows the same picture. The server keeps the slides while the room lives.
'use strict';

const boardOverlay = document.getElementById('board-overlay');
const boardState = { slides: [], index: 0, synced: false, color: '#ffffff', width: 0.006, erase: false, drawing: null, counter: 0, armed: '', armTimer: null, pending: [], flushTimer: null };
const BOARD_COLORS = ['#ffffff', '#ffd98e', '#ff9fc7', '#8fe9d2', '#8fd3ff', '#b7a2ff'];
const BOARD_WIDTHS = [0.003, 0.006, 0.014];

(() => {
  if (!boardOverlay) return;
  const $ = (id) => document.getElementById(id);
  const stage = $('board-stage');
  const canvas = $('board-canvas');
  const context = canvas.getContext('2d');
  const counter = $('board-counter');
  const prevButton = $('board-prev');
  const nextButton = $('board-next');
  const clearButton = $('board-clear');
  const deleteButton = $('board-delete');
  const eraserButton = $('board-eraser');
  const status = $('board-status');
  const colorsBox = $('board-colors');
  const widthsBox = $('board-widths');
  let canvasWidth = 0;
  let canvasHeight = 0;

  const slide = () => boardState.slides[boardState.index] || null;
  const isOpen = () => !boardOverlay.hidden;
  const isHost = () => typeof roomSettings !== 'undefined' && Boolean(roomSettings) && roomSettings.hostId === localPeerId;
  const canManage = (item) => Boolean(item) && (isHost() || item.owner === localPeerId);

  function resize() {
    const rect = stage.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvasWidth = Math.max(1, Math.round(rect.width));
    canvasHeight = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(canvasWidth * ratio);
    canvas.height = Math.round(canvasHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    redraw();
  }

  function styleFor(stroke) {
    context.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    context.strokeStyle = stroke.color;
    context.fillStyle = stroke.color;
    context.lineWidth = Math.max(1, stroke.width * canvasWidth * (stroke.erase ? 3 : 1));
    context.lineCap = 'round';
    context.lineJoin = 'round';
  }

  function drawSegment(stroke, from) {
    const points = stroke.points;
    if (!points.length) return;
    styleFor(stroke);
    if (points.length === 1) {
      context.beginPath();
      context.arc(points[0][0] * canvasWidth, points[0][1] * canvasHeight, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      return;
    }
    context.beginPath();
    const start = Math.max(0, from - 1);
    context.moveTo(points[start][0] * canvasWidth, points[start][1] * canvasHeight);
    for (let index = start + 1; index < points.length; index += 1) context.lineTo(points[index][0] * canvasWidth, points[index][1] * canvasHeight);
    context.stroke();
  }

  function redraw() {
    context.globalCompositeOperation = 'source-over';
    context.clearRect(0, 0, canvasWidth, canvasHeight);
    const current = slide();
    if (!current) return;
    for (const stroke of current.strokes) drawSegment(stroke, 0);
    context.globalCompositeOperation = 'source-over';
  }

  function say(text) {
    clearTimeout(boardState.armTimer);
    status.textContent = text;
    status.hidden = !text;
    if (text) boardState.armTimer = setTimeout(() => { status.hidden = true; }, 3500);
  }

  function updateUi() {
    const total = boardState.slides.length;
    counter.textContent = total ? `${boardState.index + 1} / ${total}` : '…';
    prevButton.disabled = boardState.index <= 0;
    nextButton.disabled = boardState.index >= total - 1;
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
  }

  function arm(kind) {
    boardState.armed = kind;
    clearTimeout(boardState.armTimer);
    boardState.armTimer = setTimeout(() => { boardState.armed = ''; updateUi(); }, 2500);
    updateUi();
  }

  function go(delta) {
    const next = Math.min(boardState.slides.length - 1, Math.max(0, boardState.index + delta));
    if (next === boardState.index) return;
    boardState.index = next;
    boardState.armed = '';
    updateUi();
    redraw();
  }

  // ----- drawing -----
  function pointFrom(event) {
    const rect = canvas.getBoundingClientRect();
    return [Math.round(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * 10000) / 10000, Math.round(Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) * 10000) / 10000];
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
    drawSegment(stroke, 0);
    boardState.flushTimer = setTimeout(flush, 50);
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
      drawSegment(stroke, stroke.points.length - 1);
    }
    if (!boardState.flushTimer) boardState.flushTimer = setTimeout(flush, 50);
  }

  function endStroke() {
    if (!boardState.drawing) return;
    flush();
    boardState.drawing = null;
  }

  // ----- events from the server -----
  window.boardReceive = (message) => {
    if (message.type === 'board-state') {
      boardState.slides = (Array.isArray(message.slides) ? message.slides : []).map(boardCleanSlide);
      boardState.synced = true;
      boardState.index = Math.min(boardState.index, Math.max(0, boardState.slides.length - 1));
      if (isOpen()) { updateUi(); redraw(); }
      return;
    }
    if (message.type === 'board-activity') {
      if (!isOpen() && typeof showRoomToast === 'function') showRoomToast(t('{name} is drawing on the whiteboard', { name: String(message.name || '') }));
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
      if (isOpen() && target === slide()) drawSegment(stroke, from);
    } else if (message.type === 'board-stroke-remove') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target) return;
      target.strokes = target.strokes.filter((item) => item.id !== message.id);
      if (isOpen() && target === slide()) redraw();
    } else if (message.type === 'board-clear') {
      const target = boardState.slides.find((item) => item.id === message.slide);
      if (!target) return;
      target.strokes = [];
      if (boardState.drawing && target === slide()) boardState.drawing = null;
      if (isOpen() && target === slide()) redraw();
    } else if (message.type === 'board-slide') {
      boardState.slides.push(boardCleanSlide(message.slide));
      if (message.by === localPeerId) boardState.index = boardState.slides.length - 1;
      if (isOpen()) { updateUi(); redraw(); }
    } else if (message.type === 'board-slide-remove') {
      const removedAt = boardState.slides.findIndex((item) => item.id === message.id);
      if (removedAt < 0) return;
      boardState.slides.splice(removedAt, 1);
      if (removedAt < boardState.index) boardState.index -= 1;
      boardState.index = Math.min(boardState.index, Math.max(0, boardState.slides.length - 1));
      if (isOpen()) { updateUi(); redraw(); }
    }
  };

  function boardCleanSlide(item) {
    return { id: String(item?.id || ''), owner: item?.owner || null, strokes: Array.isArray(item?.strokes) ? item.strokes.filter((stroke) => stroke && Array.isArray(stroke.points)) : [] };
  }

  window.boardError = (code) => { if (code === 'board-full') say(t('The board is full: clear a slide or remove one.')); };

  function open() {
    if (!roomCode) return;
    boardOverlay.hidden = false;
    boardState.synced = false;
    send({ type: 'board-sync' });
    updateUi();
    resize();
  }

  window.boardClose = () => {
    if (boardOverlay.hidden) return;
    endStroke();
    boardOverlay.hidden = true;
    boardState.synced = false;
  };

  window.boardReset = () => {
    boardOverlay.hidden = true;
    Object.assign(boardState, { slides: [], index: 0, synced: false, drawing: null, pending: [], armed: '' });
  };

  window.boardOpen = open;

  // ----- build the toolbar -----
  for (const color of BOARD_COLORS) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'board-swatch';
    swatch.dataset.color = color;
    swatch.style.setProperty('--swatch', color);
    swatch.setAttribute('aria-label', color);
    swatch.addEventListener('click', () => { boardState.color = color; boardState.erase = false; updateUi(); });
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
  eraserButton.addEventListener('click', () => { boardState.erase = !boardState.erase; updateUi(); });
  prevButton.addEventListener('click', () => go(-1));
  nextButton.addEventListener('click', () => go(1));
  $('board-add').addEventListener('click', () => send({ type: 'board-slide-add' }));
  $('board-undo').addEventListener('click', () => { const current = slide(); if (current) send({ type: 'board-undo', slide: current.id }); });
  clearButton.addEventListener('click', () => { const current = slide(); if (!current) return; if (boardState.armed !== 'clear') return arm('clear'); boardState.armed = ''; send({ type: 'board-clear', slide: current.id }); updateUi(); });
  deleteButton.addEventListener('click', () => { const current = slide(); if (!current) return; if (boardState.armed !== 'delete') return arm('delete'); boardState.armed = ''; send({ type: 'board-slide-remove', slide: current.id }); updateUi(); });
  $('board-close').addEventListener('click', window.boardClose);
  canvas.addEventListener('pointerdown', startStroke);
  canvas.addEventListener('pointermove', moveStroke);
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  new ResizeObserver(() => { if (isOpen()) resize(); }).observe(stage);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && isOpen()) { event.stopPropagation(); window.boardClose(); } }, true);
  $('board-button')?.addEventListener('click', open);
  updateUi();
})();
