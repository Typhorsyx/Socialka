// Push-уведомления (пункт 5), только Android-приложение: заявки в друзья и приглашения в комнату приходят, даже когда приложение свёрнуто.
// Токен устройства (FCM) отдаём серверу по уже авторизованному сокету друзей (friends.js), в обычном браузере и в Windows-приложении этот файл ничего не делает.
// Пока окно приложения на экране, сервер знает об этом (сообщение visibility) и push не шлёт: приглашение и так видно внутри приложения.
'use strict';

(() => {
  const cap = window.Capacitor;
  if (!cap?.isNativePlatform?.() || cap.getPlatform?.() !== 'android') return;
  const plugin = cap.Plugins?.PushNotifications;
  if (!plugin) return;
  const link = () => window.SocialkaFriendsLink;

  let token = null;
  let started = false;
  let leaving = false;

  const sendVisibility = () => link()?.send({ type: 'visibility', visible: !document.hidden });
  const sendToken = () => { if (token) link()?.send({ type: 'push-register', token, lang: getLanguage() }); };

  // Системное окно разрешения показываем один раз за установку: после отказа не надоедаем при каждом переподключении.
  async function allowed() {
    let status = await plugin.checkPermissions();
    if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
      try { if (localStorage.getItem('socialka-push-asked')) return false; localStorage.setItem('socialka-push-asked', '1'); } catch { /* хранилище необязательно */ }
      status = await plugin.requestPermissions();
    }
    return status.receive === 'granted';
  }

  async function start() {
    if (started) return;
    started = true;
    try {
      if (!(await allowed())) { started = false; return; }
      await plugin.addListener('registration', (result) => { token = result?.value || null; sendToken(); });
      await plugin.addListener('registrationError', (error) => console.log(`[push] registration failed ${String(error?.error || '').slice(0, 120)}`));
      // Нажатие на уведомление открывает приложение; к заявкам в друзья сразу показываем список друзей.
      await plugin.addListener('pushNotificationActionPerformed', (event) => {
        if (event?.notification?.data?.type !== 'invite') document.querySelector('#friends-open')?.click();
      });
      await plugin.createChannel({ id: 'friends', name: t('Friends and invitations'), importance: 4, visibility: 1, vibration: true });
      await plugin.register();
    } catch (error) {
      started = false;
      console.log(`[push] start failed ${String(error?.message || error).slice(0, 120)}`);
    }
  }

  document.addEventListener('socialka:account-ready', () => {
    leaving = false;
    sendVisibility();
    if (started) sendToken(); else start();
  });
  // Выход из аккаунта: этому устройству больше не нужны пуши прежнего человека.
  document.addEventListener('socialka:account-leaving', () => {
    if (token && !leaving) link()?.send({ type: 'push-unregister', token });
    leaving = true;
  });
  document.addEventListener('visibilitychange', sendVisibility);
  if (typeof onLanguageChange === 'function') onLanguageChange(sendToken);
})();
