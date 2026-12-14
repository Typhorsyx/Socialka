// Поднятая рука: кнопка в меню «Ещё» (или на панели, если её закрепили в настройках), значок рядом с именем и тихое уведомление остальным.
// Состояние хранится в participants (поле hand), сервер просто пересылает флажок как с микрофоном.
'use strict';

const handButton = document.querySelector('#hand-button');

function handIsRaised() {
  return Boolean(typeof localPeerId === 'string' && participants.get(localPeerId)?.hand);
}

function handRender() {
  if (!handButton) return;
  const raised = handIsRaised();
  handButton.setAttribute('aria-pressed', String(raised));
  handButton.classList.toggle('is-raised', raised);
  const label = t(raised ? 'Lower hand' : 'Raise hand');
  handButton.setAttribute('aria-label', label);
  handButton.title = label;
}

function handSet(raised) {
  const me = participants.get(localPeerId);
  if (!me) return;
  me.hand = raised;
  send({ type: 'hand', raised });
  renderParticipants();
}

// Рука другого участника: значок в карточке и короткое сообщение, когда её подняли (опустили молча).
function handApplyPeer(peerId, raised) {
  const peer = participants.get(peerId);
  if (!peer || peer.isLocal) return;
  const was = peer.hand === true;
  peer.hand = raised === true;
  renderParticipants();
  if (peer.hand && !was) showRoomToast(t('{name} raised a hand', { name: peer.name }));
}

// После переподключения сервер мог забыть нашу руку: напоминаем, если она поднята.
function handResync() {
  if (handIsRaised()) send({ type: 'hand', raised: true });
}

if (handButton) {
  handButton.addEventListener('click', () => handSet(!handIsRaised()));
  if (typeof onLanguageChange === 'function') onLanguageChange(handRender);
  handRender();
}
