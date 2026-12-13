// Экран ожидания: каждые 4 секунды спрашивает /health и, когда сервер ответил "ok", перезагружает страницу.
(function () {
  const dict = {
    uk: ['Підключення…', 'Сервер прокидається або немає зʼєднання. Ця сторінка сама відкриє застосунок.', 'Повторити', 'Автоперевірка кожні 4 с'],
    ru: ['Подключение…', 'Сервер просыпается или нет соединения. Эта страница сама откроет приложение.', 'Повторить', 'Автопроверка каждые 4 с'],
    en: ['Connecting…', 'The server is waking up or there is no connection. This page will open the app by itself.', 'Retry', 'Checking automatically every 4 s']
  };
  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();
  const d = dict[lang] || dict.en;
  document.documentElement.lang = dict[lang] ? lang : 'en';
  document.getElementById('title').textContent = d[0];
  document.getElementById('text').textContent = d[1];
  document.getElementById('retry').textContent = d[2];
  document.getElementById('auto').textContent = d[3];
  let busy = false;
  async function check() {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch('/health', { cache: 'no-store' });
      if (response.ok && (await response.text()).trim() === 'ok') { location.reload(); return; }
    } catch { /* сервер ещё недоступен */ }
    busy = false;
  }
  document.getElementById('retry').addEventListener('click', check);
  setInterval(check, 4000);
}());
