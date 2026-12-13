// Аккаунты (этап A1): вход по почте и паролю через Firebase Authentication, подтверждение почты,
// сброс пароля и никнейм. Этап G1: вход остаётся между запусками, вход через Google (в браузере). G2: в приложении Android. G3: в приложении Windows (через системный браузер). Профиль хранит сервер (/api/account/*), в Firestore клиент не ходит.
// Если на сервере аккаунты не настроены, карточка входа скрыта и приложение работает как раньше (гостевой режим).
'use strict';

(() => {
  const FIREBASE_VERSION = '10.14.1';
  const SDK_SCRIPTS = [
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app-compat.js`,
    `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth-compat.js`
  ];
  const RESEND_COOLDOWN_MS = 60000;
  const $ = (selector) => document.querySelector(selector);

  const card = $('#account-card');
  if (!card) return;
  const el = {
    guestRow: $('#account-guest'), userRow: $('#account-user'), avatar: $('#account-avatar'), nick: $('#account-nick'), email: $('#account-email'),
    openSignin: $('#account-open-signin'), openProfile: $('#account-open-profile'),
    sheet: $('#account-sheet'), title: $('#account-title'), form: $('#account-form'), intro: $('#account-intro'),
    emailField: $('#account-email-field'), emailInput: $('#account-email-input'),
    passwordField: $('#account-password-field'), passwordInput: $('#account-password-input'), passwordHint: $('#account-password-hint'),
    nickField: $('#account-nick-field'), nickInput: $('#account-nick-input'),
    submit: $('#account-submit'), secondary: $('#account-secondary'), status: $('#account-status'),
    linkA: $('#account-link-a'), linkB: $('#account-link-b'), displayName: $('#display-name'),
    google: $('#account-google'), divider: $('#account-divider'),
    avatarField: $('#account-avatar-field'), avatarPreview: $('#account-avatar-preview'), avatarPick: $('#account-avatar-pick'),
    avatarRemove: $('#account-avatar-remove'), avatarFile: $('#account-avatar-file')
  };
  const PROFILE_CACHE_KEY = 'socialka-profile-cache';

  let auth = null;
  let profile = null; // { uid, email, emailVerified, nick, avatar } или null, когда не вошли (avatar — номер версии фото или null)
  let view = 'signin';
  let nickEditing = false;
  let busy = false;
  let resendAt = 0;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`load ${src}`));
      document.head.appendChild(script);
    });
  }

  async function api(method, path, body, retry = true) {
    const user = auth.currentUser;
    if (!user) throw { code: 'no-token' };
    const token = await user.getIdToken(!retry);
    let response;
    try {
      response = await fetch(`/api/account${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': body instanceof Blob ? body.type : 'application/json' } : {}) },
        body: body ? (body instanceof Blob ? body : JSON.stringify(body)) : undefined,
        cache: 'no-store'
      });
    } catch { throw { code: 'network' }; }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && retry) return api(method, path, body, false);
    if (!response.ok) throw { code: data.error || 'server-error' };
    return data;
  }

  const AUTH_ERRORS = {
    'auth/invalid-email': 'Check the email address.',
    'auth/missing-email': 'Check the email address.',
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/invalid-login-credentials': 'Wrong email or password.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'Wrong email or password.',
    'auth/missing-password': 'Wrong email or password.',
    'auth/email-already-in-use': 'This email is already registered. Try signing in.',
    'auth/weak-password': 'Password is too short (at least 6 characters).',
    'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.',
    'auth/network-request-failed': 'No connection. Check the internet and try again.',
    'auth/user-disabled': 'This account is disabled.',
    'auth/popup-blocked': 'The pop-up was blocked. Allow pop-ups for this site and try again.',
    'auth/account-exists-with-different-credential': 'This email is already registered with another sign-in method.',
    'auth/unauthorized-domain': 'This site is not allowed for Google sign-in yet.',
    'auth/operation-not-allowed': 'Google sign-in is not enabled yet.',
    'desktop-timeout': 'Sign-in took too long. Try again.',
    'google-failed': 'Google sign-in did not work. Try again.',
    'google-no-token': 'Google sign-in did not work. Try again.'
  };
  // Google не пускает во встроенные окна (приложение на Android, Electron, браузеры внутри соцсетей): там кнопку не показываем.
  // Исключение: в приложении Android вход делает системное окно Google через плагин (этап G2), кнопка есть, если плагин встроен в APK.
  // В приложении Windows (этап G3) вход идёт через системный браузер: кнопка есть, если в .exe встроен googleSignIn (старые сборки без него кнопку не покажут).
  const nativeGoogle = () => (window.Capacitor?.isNativePlatform?.() ? window.Capacitor?.Plugins?.FirebaseAuthentication || null : null);
  function googleSupported() {
    const agent = navigator.userAgent || '';
    if (window.Capacitor?.isNativePlatform?.()) return Boolean(nativeGoogle());
    if (/Electron\//.test(agent)) return typeof window.socialkaDesktop?.googleSignIn === 'function';
    if (/; wv\)/.test(agent) || /(FBAN|FBAV|Instagram|Line\/|Snapchat|MicroMessenger)/.test(agent)) return false;
    return true;
  }
  // Последний известный профиль: чтобы при запуске сразу показать ник, не дожидаясь сервера (Render Free просыпается до минуты).
  function readProfileCache(uid) {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || 'null');
      return saved && saved.uid === uid && typeof saved.nick === 'string' ? { ...saved, avatar: Number(saved.avatar) || null } : null;
    } catch { return null; }
  }
  function writeProfileCache() {
    try {
      if (profile?.uid && profile.nick) localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({ uid: profile.uid, nick: profile.nick, email: profile.email || '', avatar: profile.avatar || null }));
      else if (!profile) localStorage.removeItem(PROFILE_CACHE_KEY);
    } catch { /* хранилище может быть недоступно */ }
  }
  function suggestNick(user) {
    const base = String(user?.email || '').split('@')[0].replace(/[^\p{L}\p{N}._-]/gu, '').slice(0, 20);
    return Array.from(base).length >= 3 ? base : '';
  }
  const SERVER_ERRORS = {
    'nick-invalid': 'Nickname must be 3 to 20 characters: letters, digits, dot, dash or underscore.',
    'nick-reserved': 'This nickname is not available.',
    'nick-taken': 'This nickname is already taken.',
    'email-not-verified': 'Confirm your email first.',
    'bad-token': 'Your session has expired. Sign in again.',
    'no-token': 'Your session has expired. Sign in again.',
    'rate-limit': 'Too many requests. Wait a minute.',
    'avatar-invalid': 'Could not use this image. Try another photo.',
    'avatar-unreadable': 'Could not use this image. Try another photo.',
    'too-large': 'Could not use this image. Try another photo.',
    'avatar-input-too-big': 'The image file is too large.',
    'avatar-gif-too-big': 'The GIF is too large (up to 8 MB).',
    'avatar-too-heavy': 'This GIF is too long or too heavy. Try a shorter one.',
    'avatar-gif-unsupported': 'Animated photos are not available right now.',
    network: 'No connection. Check the internet and try again.'
  };
  function errorText(error) {
    return t(AUTH_ERRORS[error?.code] || SERVER_ERRORS[error?.code] || 'Something went wrong. Try again.');
  }

  function setStatus(text, ok = false) {
    el.status.textContent = text || '';
    el.status.classList.toggle('ok', ok);
  }

  function setBusy(value) {
    busy = value;
    el.submit.disabled = value;
    el.secondary.disabled = value;
    el.google.disabled = value;
    el.avatarPick.disabled = value;
    el.avatarRemove.disabled = value;
  }

  // ---------- карточка на главном экране ----------
  function renderCard() {
    window.dispatchEvent(new CustomEvent('socialka-account'));
    el.guestRow.hidden = Boolean(profile);
    el.userRow.hidden = !profile;
    if (!profile) return;
    const shown = profile.nick || (profile.loading ? '…' : profile.emailVerified ? t('Choose a nickname') : t('Confirm your email'));
    el.nick.textContent = shown;
    el.email.textContent = profile.email || '';
    window.SocialkaAvatar.fill(el.avatar, { uid: profile.uid, version: profile.avatar, name: profile.nick || profile.email });
  }

  // Блок «фото» в окне аккаунта: превью, кнопка выбора и (если фото есть) «Убрать фото».
  function renderAvatarField() {
    if (!profile) return;
    window.SocialkaAvatar.fill(el.avatarPreview, { uid: profile.uid, version: profile.avatar, name: profile.nick || profile.email });
    el.avatarPick.textContent = t(profile.avatar ? 'Change photo' : 'Choose photo');
    el.avatarRemove.hidden = !profile.avatar;
  }

  async function uploadAvatar(file) {
    if (busy || !auth || !file) return;
    setStatus('');
    setBusy(true);
    try {
      const blob = await window.SocialkaAvatar.prepare(file);
      const data = await api('PUT', '/avatar', blob);
      profile = { ...profile, avatar: data.avatar || null };
      writeProfileCache();
      renderCard();
      renderAvatarField();
      setStatus(t('Photo updated.'), true);
    } catch (error) { setStatus(errorText(error)); }
    el.avatarFile.value = '';
    setBusy(false);
  }

  async function removeAvatar() {
    if (busy || !auth || !profile?.avatar) return;
    setStatus('');
    setBusy(true);
    try {
      await api('DELETE', '/avatar');
      profile = { ...profile, avatar: null };
      writeProfileCache();
      renderCard();
      renderAvatarField();
      setStatus(t('Photo removed.'), true);
    } catch (error) { setStatus(errorText(error)); }
    setBusy(false);
  }

  function applyNickToName() {
    if (!profile?.nick || !el.displayName) return;
    el.displayName.value = profile.nick;
    el.displayName.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function loadProfile() {
    const user = auth.currentUser;
    if (!user) { profile = null; return; }
    if (!user.emailVerified) { profile = { uid: user.uid, email: user.email, emailVerified: false, nick: null }; return; }
    try {
      const data = await api('GET', '/me');
      profile = { uid: user.uid, email: data.email || user.email, emailVerified: true, nick: data.nick || null, avatar: data.avatar || null };
      writeProfileCache();
    } catch (error) {
      // Нет связи с сервером: показываем, что вошли, но ник пока неизвестен.
      profile = { uid: user.uid, email: user.email, emailVerified: true, nick: profile?.nick || null, avatar: profile?.avatar || null };
      if (error?.code === 'bad-token') setStatus(errorText(error));
    }
    applyNickToName();
  }

  // ---------- экран входа (sheet) ----------
  function setVisible(element, visible) { element.hidden = !visible; }

  function configure({ title, intro, email, password, passwordNew, nick, avatar, submit, secondary, linkA, linkB, google }) {
    el.title.textContent = t(title);
    el.intro.textContent = intro || '';
    setVisible(el.intro, Boolean(intro));
    setVisible(el.emailField, Boolean(email));
    setVisible(el.passwordField, Boolean(password));
    setVisible(el.passwordHint, Boolean(passwordNew));
    el.passwordInput.autocomplete = passwordNew ? 'new-password' : 'current-password';
    el.emailInput.autocomplete = passwordNew ? 'email' : 'username'; // менеджер паролей подставит сохранённые данные
    const showGoogle = Boolean(google) && googleSupported();
    setVisible(el.google, showGoogle);
    setVisible(el.divider, showGoogle);
    setVisible(el.nickField, Boolean(nick));
    setVisible(el.avatarField, Boolean(avatar));
    setVisible(el.submit, Boolean(submit));
    el.submit.textContent = submit ? t(submit) : '';
    setVisible(el.secondary, Boolean(secondary));
    el.secondary.textContent = secondary ? t(secondary.label) : '';
    el.secondary.onclick = secondary ? secondary.run : null;
    for (const [button, link] of [[el.linkA, linkA], [el.linkB, linkB]]) {
      setVisible(button, Boolean(link));
      button.textContent = link ? t(link.label) : '';
      button.onclick = link ? link.run : null;
    }
  }

  function showView(name, { keepStatus = false } = {}) {
    view = name;
    if (!keepStatus) setStatus('');
    const email = profile?.email || el.emailInput.value.trim();
    if (name === 'signin') {
      configure({ title: 'Sign in', email: true, password: true, submit: 'Sign in', google: true,
        linkA: { label: 'Forgot password?', run: () => showView('reset') }, linkB: { label: 'No account yet? Create one', run: () => showView('register') } });
    } else if (name === 'register') {
      configure({ title: 'Create account', email: true, password: true, passwordNew: true, submit: 'Create account', google: true,
        linkA: { label: 'Already have an account? Sign in', run: () => showView('signin') } });
    } else if (name === 'reset') {
      configure({ title: 'Reset password', intro: t('Enter your email and we will send a link to set a new password.'), email: true, submit: 'Send link',
        linkA: { label: 'Back to sign in', run: () => showView('signin') } });
    } else if (name === 'verify') {
      configure({ title: 'Confirm your email', intro: `${t('We sent a letter to {email}. Open it, tap the link, then come back here.', { email })} ${t('Check the Spam folder too.')}`, submit: 'I confirmed',
        secondary: { label: 'Send again', run: resendVerification }, linkA: { label: 'Sign out', run: signOut } });
    } else if (name === 'nick') {
      configure({ title: 'Choose a nickname', intro: t('Friends will find you by it. 3 to 20 characters: letters, digits, dot, dash, underscore.'), nick: true, submit: 'Save',
        linkA: nickEditing ? { label: 'Back', run: () => { nickEditing = false; showView('profile'); } } : { label: 'Sign out', run: signOut } });
      if (!el.nickInput.value) el.nickInput.value = profile?.nick || suggestNick(auth?.currentUser);
    } else if (name === 'profile') {
      configure({ title: 'Your account', intro: `${profile?.nick || ''} · ${profile?.email || ''}`, avatar: true, secondary: { label: 'Change nickname', run: () => { nickEditing = true; el.nickInput.value = profile?.nick || ''; showView('nick'); } },
        linkA: { label: 'Sign out', run: signOut }, linkB: { label: 'Delete account', run: () => showView('delete') } });
      renderAvatarField();
    } else if (name === 'delete') {
      configure({ title: 'Delete account', intro: t('This permanently deletes your account, nickname, photo and friends list. It cannot be undone.'), submit: 'Delete account forever',
        linkA: { label: 'Back', run: () => showView('profile') } });
    }
  }

  function viewForState(preferred) {
    if (!profile) return preferred === 'register' ? 'register' : 'signin';
    if (!profile.emailVerified) return 'verify';
    if (!profile.nick) return 'nick';
    return 'profile';
  }

  function openSheet(preferred) {
    nickEditing = false;
    el.passwordInput.value = '';
    showView(viewForState(preferred));
    el.sheet.hidden = false;
    setTimeout(() => [el.emailInput, el.passwordInput, el.nickInput].find((input) => !input.closest('[hidden]'))?.focus(), 50);
  }

  function closeSheet() {
    if (busy) window.socialkaDesktop?.cancelGoogleSignIn?.(); // закрыли окно, пока ждали вход в браузере: отменяем ожидание
    el.sheet.hidden = true;
    el.passwordInput.value = '';
    setStatus('');
  }

  // ---------- действия ----------
  async function afterAuthChange(preferred) {
    await loadProfile();
    renderCard();
    if (el.sheet.hidden) return;
    const next = viewForState(preferred);
    if (next === 'profile') closeSheet(); // всё готово: вошли, почта подтверждена, ник есть
    else showView(next);
  }

  async function resendVerification() {
    const user = auth.currentUser;
    if (!user || busy) return;
    const wait = Math.ceil((resendAt - Date.now()) / 1000);
    if (wait > 0) return setStatus(t('Wait {n} s before sending again.', { n: wait }));
    setBusy(true);
    try {
      auth.languageCode = getLanguage();
      await user.sendEmailVerification();
      resendAt = Date.now() + RESEND_COOLDOWN_MS;
      setStatus(t('Letter sent.'), true);
    } catch (error) { setStatus(errorText(error)); }
    setBusy(false);
  }

  async function checkVerified(silent) {
    const user = auth.currentUser;
    if (!user || user.emailVerified && profile?.emailVerified) return;
    try { await user.reload(); } catch (error) { if (!silent) setStatus(errorText(error)); return; }
    if (!user.emailVerified) { if (!silent) setStatus(t('Email is not confirmed yet. Open the link in the letter.')); return; }
    try { await user.getIdToken(true); } catch { /* повторим в api() */ }
    await afterAuthChange();
  }

  async function signOut() {
    try { await auth.signOut(); } catch { /* уже вышли */ }
    try { await nativeGoogle()?.signOut(); } catch { /* в приложении Google-вход мог не использоваться */ }
    profile = null;
    writeProfileCache();
    renderCard();
    closeSheet();
  }

  async function signInWithGoogle() {
    if (busy || !auth) return;
    setStatus('');
    setBusy(true);
    try {
      auth.languageCode = getLanguage();
      const native = nativeGoogle();
      if (window.socialkaDesktop?.googleSignIn && /Electron\//.test(navigator.userAgent || '')) {
        // Приложение Windows: Google открывается в системном браузере, приложение получает токен обратно (этап G3).
        setStatus(t('Finish signing in in your browser, then come back here.'));
        const result = await window.socialkaDesktop.googleSignIn(getLanguage());
        if (!result?.ok) throw { code: result?.error === 'cancelled' ? 'SIGN_IN_CANCELED' : result?.error === 'timeout' ? 'desktop-timeout' : 'google-failed' };
        await auth.signInWithCustomToken(result.token);
        setStatus('');
      } else if (native) {
        // Приложение Android: системное окно выбора аккаунта Google, плагин отдаёт idToken, дальше входим тем же Firebase, что и в браузере.
        const result = await native.signInWithGoogle();
        const idToken = result?.credential?.idToken;
        if (!idToken) throw { code: 'google-no-token' };
        await auth.signInWithCredential(window.firebase.auth.GoogleAuthProvider.credential(idToken));
      } else {
        const provider = new window.firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await auth.signInWithPopup(provider);
      }
      await afterAuthChange();
    } catch (error) {
      // Закрыли окно Google сами: это не ошибка.
      const cancelled = ['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'SIGN_IN_CANCELED', 'SIGN_IN_CANCELLED'].includes(error?.code) || /cancel/i.test(String(error?.message || ''));
      if (!cancelled) {
        console.log(`[account] google sign-in failed ${String(error?.code || '')} ${String(error?.message || '').slice(0, 120)}`);
        setStatus(errorText(error?.code && (AUTH_ERRORS[error.code] || SERVER_ERRORS[error.code]) ? error : { code: 'google-failed' }));
      }
    }
    setBusy(false);
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !auth) return;
    const email = el.emailInput.value.trim();
    const password = el.passwordInput.value;
    setStatus('');
    setBusy(true);
    try {
      if (view === 'signin') {
        if (!email) throw { code: 'auth/invalid-email' };
        await auth.signInWithEmailAndPassword(email, password);
        await afterAuthChange();
      } else if (view === 'register') {
        if (!email) throw { code: 'auth/invalid-email' };
        if (password.length < 6) throw { code: 'auth/weak-password' };
        auth.languageCode = getLanguage();
        const credential = await auth.createUserWithEmailAndPassword(email, password);
        try { await credential.user.sendEmailVerification(); resendAt = Date.now() + RESEND_COOLDOWN_MS; } catch { /* можно отправить ещё раз кнопкой */ }
        await afterAuthChange();
      } else if (view === 'reset') {
        if (!email) throw { code: 'auth/invalid-email' };
        auth.languageCode = getLanguage();
        try { await auth.sendPasswordResetEmail(email); }
        catch (error) { if (error?.code !== 'auth/user-not-found') throw error; }
        setStatus(t('If this email has an account, a letter with a link is on its way.'), true);
      } else if (view === 'verify') {
        await checkVerified(false);
      } else if (view === 'delete') {
        await api('DELETE', '', { confirm: 'delete' });
        await signOut();
      } else if (view === 'nick') {
        const data = await api('POST', '/nick', { nick: el.nickInput.value });
        profile = { uid: data.uid, email: data.email, emailVerified: true, nick: data.nick, avatar: data.avatar || null };
        nickEditing = false;
        renderCard();
        applyNickToName();
        closeSheet();
      }
    } catch (error) {
      setStatus(errorText(error));
    }
    el.passwordInput.value = '';
    setBusy(false);
  }

  async function init() {
    let config;
    try {
      const response = await fetch('/api/account/config', { cache: 'no-store' });
      config = await response.json();
    } catch { return; }
    if (!config?.enabled || !config.firebase) return;
    try { for (const src of SDK_SCRIPTS) await loadScript(src); }
    catch { return; } // нет доступа к Firebase: остаёмся в гостевом режиме
    try {
      window.firebase.initializeApp(config.firebase);
      auth = window.firebase.auth();
    } catch { return; }
    auth.languageCode = getLanguage();
    // Вход запоминается на устройстве (в Firebase это поведение по умолчанию; задаём явно). Выйти можно кнопкой «Выйти».
    try { await auth.setPersistence(window.firebase.auth.Auth.Persistence.LOCAL); } catch { /* без хранилища вход будет только на время сессии */ }
    onLanguageChange((language) => {
      auth.languageCode = language;
      renderCard();
      if (!el.sheet.hidden) showView(view);
    });
    window.SocialkaAccount = { profile: () => profile, getToken: (force) => auth.currentUser.getIdToken(Boolean(force)) };
    el.openSignin.addEventListener('click', () => openSheet('signin'));
    el.openProfile.addEventListener('click', () => openSheet());
    el.google.addEventListener('click', signInWithGoogle);
    el.avatarPick.addEventListener('click', () => { if (!busy) el.avatarFile.click(); });
    el.avatarFile.addEventListener('change', () => uploadAvatar(el.avatarFile.files?.[0]));
    el.avatarRemove.addEventListener('click', removeAvatar);
    el.form.addEventListener('submit', submit);
    for (const target of document.querySelectorAll('[data-close-account]')) target.addEventListener('click', closeSheet);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !el.sheet.hidden) closeSheet(); });
    // Пользователь подтвердил почту в браузере/почтовом приложении и вернулся: проверяем без нажатия кнопки.
    const recheck = () => { if (!el.sheet.hidden && view === 'verify') checkVerified(true); };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck(); });
    // Карточка появляется, когда известно, вошли мы или нет: без мигания кнопки «Войти» при запуске уже вошедшего.
    let firstState = true;
    auth.onAuthStateChanged(async (user) => {
      if (firstState) {
        firstState = false;
        if (user) {
          const cached = readProfileCache(user.uid);
          profile = { uid: user.uid, email: cached?.email || user.email, emailVerified: user.emailVerified, nick: cached?.nick || null, loading: true };
          if (!user.emailVerified) profile.loading = false;
        }
        renderCard();
        card.hidden = false;
      }
      await loadProfile();
      renderCard();
    });
  }

  init();
})();
