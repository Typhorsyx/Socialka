'use strict';

// Аккаунты (этап A1). Firebase Authentication хранит почту и пароль, Firestore хранит профиль.
// Клиент в Firestore напрямую НЕ ходит (правила базы: всё закрыто): все операции идут через сервер,
// который проверяет Firebase ID-токен и пишет в базу через firebase-admin.
// Если переменные окружения не заданы, аккаунты просто выключены и приложение работает как раньше (гостевой вход).

const NICK_RE = /^[\p{L}\p{N}_.-]{3,20}$/u;
const RESERVED_NICKS = new Set(['admin', 'administrator', 'socialka', 'support', 'system', 'moderator', 'guest']);
const WEB_CONFIG_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId'];

class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// FIREBASE_WEB_CONFIG: можно вставить как JSON, так и как JS-объект из консоли Firebase (с ключами без кавычек).
function parseWebConfig(raw) {
  if (!raw) return null;
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { /* пробуем вытащить пары key: "value" */ }
  if (!parsed || typeof parsed !== 'object') {
    parsed = {};
    for (const match of String(raw).matchAll(/([A-Za-z]+)\s*:\s*["']([^"']*)["']/g)) parsed[match[1]] = match[2];
  }
  const config = {};
  for (const key of WEB_CONFIG_KEYS) if (typeof parsed[key] === 'string' && parsed[key]) config[key] = parsed[key];
  return config.apiKey && config.projectId && config.appId ? config : null;
}

// FIREBASE_SERVICE_ACCOUNT: JSON ключа сервисного аккаунта (или он же в base64).
function parseServiceAccount(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  for (const candidate of [text, () => Buffer.from(text, 'base64').toString('utf8')]) {
    try {
      const parsed = JSON.parse(typeof candidate === 'function' ? candidate() : candidate);
      if (parsed && parsed.private_key && parsed.client_email) return parsed;
    } catch { /* следующий вариант */ }
  }
  return null;
}

function normalizeNick(value) {
  const nick = String(value ?? '').normalize('NFC').trim();
  if (!NICK_RE.test(nick)) throw new AccountError(400, 'nick-invalid', 'Nickname must be 3 to 20 characters: letters, digits, dot, dash or underscore.');
  if (nick.startsWith('__') || RESERVED_NICKS.has(nick.toLowerCase())) throw new AccountError(400, 'nick-reserved', 'This nickname is not available.');
  return { nick, nickLower: nick.toLowerCase() };
}

function createLimiter(max, windowMs, now = Date.now) {
  const hits = new Map();
  return function allow(key) {
    const time = now();
    const recent = (hits.get(key) || []).filter((stamp) => time - stamp < windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(time);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [mapKey, stamps] of hits) if (!stamps.some((stamp) => time - stamp < windowMs)) hits.delete(mapKey);
    return true;
  };
}

// auth и db: объекты firebase-admin (admin.auth(), admin.firestore()); в тестах подставляются заглушки.
function createAccounts({ auth, db, webConfig, now = Date.now }) {
  const meLimiter = createLimiter(120, 60000, now);
  const nickLimiter = createLimiter(12, 60000, now);
  const desktopLimiter = createLimiter(10, 60000, now);

  async function verifyToken(token) {
    if (!token) throw new AccountError(401, 'no-token', 'Sign in first.');
    try {
      const decoded = await auth.verifyIdToken(token);
      return { uid: decoded.uid, email: decoded.email || '', emailVerified: decoded.email_verified === true };
    } catch {
      throw new AccountError(401, 'bad-token', 'Your session has expired. Sign in again.');
    }
  }

  async function authenticate(req) {
    const header = String(req.headers.authorization || '');
    return verifyToken(header.startsWith('Bearer ') ? header.slice(7).trim() : '');
  }

  async function getProfile(user) {
    const snap = await db.collection('users').doc(user.uid).get();
    const data = snap.exists ? snap.data() : null;
    return { uid: user.uid, email: user.email, emailVerified: user.emailVerified, nick: data?.nick || null };
  }

  async function setNick(user, value) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    const { nick, nickLower } = normalizeNick(value);
    await db.runTransaction(async (tx) => {
      const nickRef = db.collection('nicks').doc(nickLower);
      const userRef = db.collection('users').doc(user.uid);
      const [nickSnap, userSnap] = await Promise.all([tx.get(nickRef), tx.get(userRef)]);
      if (nickSnap.exists && nickSnap.data().uid !== user.uid) throw new AccountError(409, 'nick-taken', 'This nickname is already taken.');
      const old = userSnap.exists ? userSnap.data() : null;
      if (old?.nickLower && old.nickLower !== nickLower) tx.delete(db.collection('nicks').doc(old.nickLower));
      tx.set(nickRef, { uid: user.uid });
      tx.set(userRef, { nick, nickLower, emailLower: user.email.toLowerCase(), createdAt: old?.createdAt ?? now() }, { merge: true });
    });
    return getProfile(user);
  }

  // Этап G3: вход через Google в Windows-приложении. Окно Electron Google не пускает, поэтому человек входит в системном браузере
  // на странице /desktop-login.html, а сервер по его ID-токену выдаёт короткоживущий (до часа) custom-токен для приложения (signInWithCustomToken).
  // Токен выдаётся только тому, кто уже вошёл (проверяем ID-токен), и только для его собственного uid.
  async function desktopToken(user) {
    if (!user.emailVerified) throw new AccountError(403, 'email-not-verified', 'Confirm your email first.');
    if (!desktopLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
    return auth.createCustomToken(user.uid);
  }

  function register(app, express) {
    const router = express.Router();
    router.use(express.json({ limit: '2kb' }));
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    const wrap = (handler) => async (req, res) => {
      try { await handler(req, res); }
      catch (error) {
        if (error instanceof AccountError) return res.status(error.status).json({ error: error.code, message: error.message });
        console.log(`[account] error ${String(error.message).replace(/[\r\n]/g, ' ').slice(0, 160)}`);
        res.status(500).json({ error: 'server-error', message: 'Something went wrong. Try again.' });
      }
    };
    router.get('/config', (_req, res) => res.json({ enabled: true, firebase: webConfig }));
    router.get('/me', wrap(async (req, res) => {
      const user = await authenticate(req);
      if (!meLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
      res.json(await getProfile(user));
    }));
    router.post('/nick', wrap(async (req, res) => {
      const user = await authenticate(req);
      if (!nickLimiter(user.uid)) throw new AccountError(429, 'rate-limit', 'Too many requests. Wait a minute.');
      res.json(await setNick(user, req.body?.nick));
    }));
    router.post('/desktop-token', wrap(async (req, res) => {
      const user = await authenticate(req);
      res.json({ token: await desktopToken(user) });
    }));
    app.use('/api/account', router);
  }

  return { enabled: true, db, register, authenticate, verifyToken, getProfile, setNick, desktopToken };
}

// firebase-admin 12+ даёт модульный API (firebase-admin/app, /auth, /firestore); старый admin.credential в 14-й версии убран.
// Сначала пробуем модульный API, затем старый (для старых версий пакета). Загрузчик можно подменить в тестах.
function loadFirebase() {
  let modular = null;
  try {
    const app = require('firebase-admin/app');
    const auth = require('firebase-admin/auth');
    const firestore = require('firebase-admin/firestore');
    modular = { app, auth, firestore };
  } catch (error) {
    if (error && error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  if (modular && typeof modular.app.cert === 'function' && typeof modular.app.initializeApp === 'function') {
    return {
      init: (serviceAccount) => {
        const app = modular.app.initializeApp({ credential: modular.app.cert(serviceAccount) });
        return { auth: modular.auth.getAuth(app), db: modular.firestore.getFirestore(app) };
      },
    };
  }
  const admin = require('firebase-admin');
  if (!admin.credential || typeof admin.credential.cert !== 'function') throw new Error('unsupported firebase-admin version');
  return {
    init: (serviceAccount) => {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
      return { auth: admin.auth(), db: admin.firestore() };
    },
  };
}

// Подключает аккаунты к express-приложению. Без настроек отдаёт {enabled:false}, остальное приложение не трогает.
function setupAccounts(app, express, env = process.env, loader = loadFirebase) {
  const serviceAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);
  const webConfig = parseWebConfig(env.FIREBASE_WEB_CONFIG);
  const disable = (reason) => {
    console.log(`[account] disabled: ${reason}`);
    app.get('/api/account/config', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ enabled: false }); });
    return null;
  };
  if (!serviceAccount || !webConfig) return disable('set FIREBASE_SERVICE_ACCOUNT and FIREBASE_WEB_CONFIG');
  let firebase;
  try { firebase = loader(); }
  catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND') return disable('firebase-admin is not installed (npm install firebase-admin)');
    return disable(`load failed: ${String(error && error.message).slice(0, 160)}`);
  }
  try {
    const { auth, db } = firebase.init(serviceAccount);
    const accounts = createAccounts({ auth, db, webConfig });
    accounts.register(app, express);
    console.log(`[account] enabled, project ${webConfig.projectId}`);
    return accounts;
  } catch (error) {
    return disable(`init failed: ${String(error.message).slice(0, 160)}`);
  }
}

module.exports = { createLimiter, setupAccounts, createAccounts, parseWebConfig, parseServiceAccount, normalizeNick, AccountError };
