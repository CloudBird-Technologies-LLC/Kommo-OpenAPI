'use strict';

// Cuenta de administración y configuración inicial (data/admin.json).
//  - Primer arranque: no hay admin → el panel muestra el asistente de instalación. Para que nadie más
//    pueda "reclamar" el servidor recién desplegado, se pide un código de instalación que solo aparece
//    en los logs del contenedor (o el valor de SETUP_TOKEN si se define).
//  - Admin: usuario + contraseña (scrypt) para entrar al panel, y la API key global para integraciones.
//  - Sesiones del panel: token aleatorio en una cookie HttpOnly; caducan a las 12 h o al reiniciar.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_MS = 12 * 60 * 60_000;
const USER_RE = /^[A-Za-z0-9._@-]{3,64}$/;

const newGlobalKey = () => 'kog_' + crypto.randomBytes(32).toString('base64url');

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const test = crypto.scryptSync(String(password), Buffer.from(salt, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const ref = Buffer.from(hash, 'base64');
  return ref.length === test.length && crypto.timingSafeEqual(ref, test);
}

function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 10) throw Object.assign(new Error('La contraseña debe tener al menos 10 caracteres'), { status: 400 });
  if (p.length > 200) throw Object.assign(new Error('La contraseña es demasiado larga'), { status: 400 });
}

class AdminStore {
  constructor(dir) {
    this.file = path.join(dir, 'admin.json');
    fs.mkdirSync(dir, { recursive: true });
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = null; }
    this.sessions = new Map();          // token → { user, expires }
    this.attempts = new Map();          // ip → { n, until }
    this.setupCode = null;
    if (!this.configured) {
      this.setupCode = process.env.SETUP_TOKEN || crypto.randomBytes(4).toString('hex').toUpperCase();
    }
  }

  get configured() { return !!(this.data && this.data.username && this.data.password); }
  get apiKey() { return this.data && this.data.apiKey; }
  get username() { return this.data && this.data.username; }

  _save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 }); }

  /** Asistente de instalación: crea el admin y la API key global. */
  setup({ code, username, password }) {
    if (this.configured) throw Object.assign(new Error('El servidor ya está configurado'), { status: 409 });
    const a = Buffer.from(String(code || '').trim().toUpperCase()); const b = Buffer.from(String(this.setupCode).toUpperCase());
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw Object.assign(new Error('Código de instalación incorrecto. Lo encontrarás en los logs del servidor.'), { status: 403 });
    if (!USER_RE.test(String(username || ''))) throw Object.assign(new Error('Usuario inválido (3–64 caracteres: letras, números, . _ @ -)'), { status: 400 });
    checkPassword(password);
    this.data = { username: String(username), password: hashPassword(password), apiKey: newGlobalKey(), createdAt: Date.now() };
    this._save();
    this.setupCode = null;
    return { username: this.data.username, apiKey: this.data.apiKey };
  }

  // ---------- Inicio de sesión del panel ----------

  _throttle(ip) {
    const a = this.attempts.get(ip);
    if (a && a.until > Date.now() && a.n >= 8) throw Object.assign(new Error('Demasiados intentos. Espera unos minutos.'), { status: 429 });
  }

  _fail(ip) {
    const a = this.attempts.get(ip);
    const fresh = !a || a.until < Date.now();
    this.attempts.set(ip, { n: fresh ? 1 : a.n + 1, until: fresh ? Date.now() + 15 * 60_000 : a.until });
  }

  login({ username, password }, ip) {
    if (!this.configured) throw Object.assign(new Error('Primero completa la configuración inicial'), { status: 409 });
    this._throttle(ip);
    const okUser = String(username || '') === this.data.username;
    const okPass = verifyPassword(password, this.data.password); // siempre se calcula: mismo tiempo con o sin usuario válido
    if (!okUser || !okPass) { this._fail(ip); throw Object.assign(new Error('Usuario o contraseña incorrectos'), { status: 401 }); }
    this.attempts.delete(ip);
    return this.createSession();
  }

  createSession() {
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, { user: this.data.username, expires: Date.now() + SESSION_MS });
    return token;
  }

  session(token) {
    const s = token && this.sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) { this.sessions.delete(token); return null; }
    return s;
  }

  logout(token) { this.sessions.delete(token); }

  // ---------- Ajustes ----------

  changePassword({ current, password }) {
    if (!verifyPassword(current, this.data.password)) throw Object.assign(new Error('La contraseña actual no es correcta'), { status: 403 });
    checkPassword(password);
    this.data.password = hashPassword(password);
    this._save();
    this.sessions.clear(); // cierra las demás sesiones
  }

  regenerateKey() { this.data.apiKey = newGlobalKey(); this._save(); return this.data.apiKey; }
}

module.exports = { AdminStore };
