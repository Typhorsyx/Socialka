// Offers to return to the last room after the app was closed without pressing "Leave".
// The room password is never stored: the server lets the same participant back for a short
// time without it, and after that the password has to be typed again.
const LAST_ROOM_KEY = 'socialka-last-room';
const LAST_ROOM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ROOM_LOCK_NAME = 'socialka-in-room';
const returnCard = document.querySelector('#return-card');
const returnRoomLine = document.querySelector('#return-room');
const returnYesButton = document.querySelector('#return-yes');
let returningRoom = null;
let unlockRoom = null;

function readLastRoom() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_ROOM_KEY));
    if (saved?.code && saved.clientId && Date.now() - saved.at < LAST_ROOM_MAX_AGE_MS) return saved;
  } catch { /* Storage is optional. */ }
  return null;
}

// While this tab is in a room it holds a lock, so a second tab does not offer to take over the call.
function holdRoomLock() {
  if (unlockRoom || !navigator.locks) return;
  const released = new Promise((resolve) => { unlockRoom = resolve; });
  navigator.locks.request(ROOM_LOCK_NAME, { mode: 'shared' }, () => released).catch(() => {});
}

function releaseRoomLock() {
  unlockRoom?.();
  unlockRoom = null;
}

async function roomOpenElsewhere() {
  try {
    const state = await navigator.locks?.query();
    return Boolean(state?.held?.some((lock) => lock.name === ROOM_LOCK_NAME));
  } catch { return false; }
}

function rememberLastRoom() {
  returningRoom = null;
  holdRoomLock();
  const record = { code: roomCode, clientId, name: localDisplayName, roomName: roomSettings?.name || roomCode, at: Date.now() };
  try { localStorage.setItem(LAST_ROOM_KEY, JSON.stringify(record)); } catch { /* Storage is optional. */ }
}

function forgetLastRoom() {
  const saved = readLastRoom();
  // Another tab may have saved its own room since; leave that one alone.
  if (saved && saved.clientId !== clientId && saved.code !== roomCode) return;
  try { localStorage.removeItem(LAST_ROOM_KEY); } catch { /* Storage is optional. */ }
}

function hideReturnCard() {
  returnCard.hidden = true;
}

function showReturnCard(saved) {
  returnRoomLine.textContent = `${t('Room “{name}”', { name: saved.roomName })} · ${saved.code}`;
  returnYesButton.disabled = false;
  returnCard.hidden = false;
}

// true: the room exists, false: it is gone, null: the server could not be asked.
async function lastRoomExists(code) {
  try {
    const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, { cache: 'no-store' });
    if (response.status === 404) return false;
    return response.ok ? true : null;
  } catch { return null; }
}

function reportRoomGone(saved) {
  try { localStorage.removeItem(LAST_ROOM_KEY); } catch { /* Storage is optional. */ }
  hideReturnCard();
  joinStatus.textContent = t('The room “{name}” no longer exists.', { name: saved.roomName });
}

async function offerLastRoom() {
  const saved = readLastRoom();
  if (!saved) return;
  // An invite link to a different room wins over the offer.
  if (inviteRoomCode && inviteRoomCode.trim().toUpperCase() !== saved.code) return;
  if (await roomOpenElsewhere()) return;
  const exists = await lastRoomExists(saved.code);
  if (window.SocialkaRoom.busy()) return;
  if (exists === false) reportRoomGone(saved);
  else showReturnCard(saved);
}

async function returnToLastRoom() {
  const saved = readLastRoom();
  if (!saved || window.SocialkaRoom.busy()) return hideReturnCard();
  returnYesButton.disabled = true;
  joinStatus.textContent = '';
  startKeepAliveAudio(); // Must start from the tap itself.
  if (await lastRoomExists(saved.code) === false) {
    stopKeepAliveAudio();
    return reportRoomGone(saved);
  }
  if (window.SocialkaRoom.busy()) return hideReturnCard();
  adoptClientId(saved.clientId);
  roomInput.value = saved.code;
  returningRoom = saved;
  const started = await startCall(saved.code, saved.name, {
    roomAction: { type: 'join', roomCode: saved.code, password: '', fresh: true }
  });
  if (!started) {
    returningRoom = null;
    showReturnCard(saved);
  }
}

// Called after the server refused the return and the join screen is back.
function handleReturnError(code, saved) {
  if (code === 'room-not-found') return reportRoomGone(saved);
  if (code === 'banned') return hideReturnCard(); // The host removed this person: do not offer to return.
  if (code === 'password-required') {
    showJoinFormButton.click();
    roomInput.value = saved.code;
    joinPasswordField.hidden = false;
    joinStatus.textContent = t('Enter the room password to return.');
    joinPasswordInput.focus();
    return;
  }
  showReturnCard(saved); // Locked, full and so on: the person can try again later.
}

returnYesButton.addEventListener('click', () => { void returnToLastRoom(); });
document.querySelector('#return-no').addEventListener('click', () => {
  try { localStorage.removeItem(LAST_ROOM_KEY); } catch { /* Storage is optional. */ }
  hideReturnCard();
});
onLanguageChange(() => {
  const saved = readLastRoom();
  if (saved && !returnCard.hidden) showReturnCard(saved);
});
void offerLastRoom();
