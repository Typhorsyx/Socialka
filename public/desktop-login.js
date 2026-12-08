// Этап G3: страница входа через Google для приложения Windows. Открывается в системном браузере с параметрами ?port=...&state=...&lang=...
// После входа получает у сервера custom-токен и формой (POST) отправляет его на 127.0.0.1:port/callback, где его ждёт приложение.
'use strict';

(() => {
  const FIREBASE_VERSION = '10.14.1';
  const SDK_SCRIPTS = [
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app-compat.js`,
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth-compat.js`
  ];
  const button = document.querySelector('#dl-google');
  const statusEl = document.querySelector('#dl-status');
  const params = new URLSearchParams(location.search);
  const port = Number(params.get('port'));
  const state = String(params.get('state') || '');
  const lang = params.get('lang');
  if (I18N_LANGUAGES.includes(lang)) setLanguage(lang);

  let auth = null;
  let busy = false;

  const setStatus = (text, ok = false) => { statusEl.textContent = text || ''; statusEl.classList.toggle('ok', ok); };
  const loadScript = (src) => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`load ${src}`));
    document.head.appendChild(script);
  });

  const ERRORS = {
    'auth/popup-blocked': 'The pop-up was blocked. Allow pop-ups for this site and try again.',
    'auth/account-exists-with-different-credential': 'This email is already registered with another sign-in method.',
    'auth/unauthorized-domain': 'This site is not allowed for Google sign-in yet.',
    'auth/operation-not-allowed': 'Google sign-in is not enabled yet.',
    'auth/network-request-failed': 'No connection. Check the internet and try again.',
    'email-not-verified': 'Confirm your email first.',
    'rate-limit': 'Too many requests. Wait a minute.'
  };

  // Ссылка должна прийти из приложения: нужен порт локального сервера и секрет state.
  const linkValid = Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[\w-]{16,64}$/.test(state);

  // Токен уходит обычной формой: переход на http://127.0.0.1 из https-страницы разрешён, а запрос fetch браузеры могут блокировать.
  function sendToApp(token) {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = `http://127.0.0.1:${port}/callback`;
    form.acceptCharset = 'utf-8';
    for (const [name, value] of [['state', state], ['token', token]]) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
  }

  async function signIn() {
    if (busy || !auth) return;
    busy = true;
    button.disabled = true;
    setStatus('');
    try {
      auth.languageCode = getLanguage();
      const provider = new window.firebase.auth.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const credential = await auth.signInWithPopup(provider);
      const idToken = await credential.user.getIdToken();
      let response;
      try {
        response = await fetch('/api/account/desktop-token', { method: 'POST', headers: { Authorization: `Bearer ${idToken}` }, cache: 'no-store' });
      } catch { throw { code: 'auth/network-request-failed' }; }
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.token) throw { code: data.error || 'failed' };
      setStatus(t('Done. Returning to the app…'), true);
      sendToApp(data.token);
      // Токен ушёл в приложение; в этом браузере вход больше не нужен.
      try { await auth.signOut(); } catch { /* не страшно */ }
      return;
    } catch (error) {
      const cancelled = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(error?.code);
      if (!cancelled) setStatus(t(ERRORS[error?.code] || 'Google sign-in did not work. Try again.'));
    }
    busy = false;
    button.disabled = false;
  }

  async function init() {
    if (!linkValid) { button.hidden = true; setStatus(t('This link is not valid. Start sign-in again from the app.')); return; }
    let config;
    try { config = await (await fetch('/api/account/config', { cache: 'no-store' })).json(); }
    catch { setStatus(t('No connection. Check the internet and try again.')); return; }
    if (!config?.enabled || !config.firebase) { button.hidden = true; setStatus(t('Google sign-in is not enabled yet.')); return; }
    try {
      for (const src of SDK_SCRIPTS) await loadScript(src);
      window.firebase.initializeApp(config.firebase);
      auth = window.firebase.auth();
    } catch { setStatus(t('No connection. Check the internet and try again.')); return; }
    button.disabled = false;
    button.addEventListener('click', signIn);
  }

  init();
})();
