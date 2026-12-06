'use strict';

// Instancias: cada una es un navegador Chromium propio, sin ventana, con su
// perfil en data/instances/<nombre>. Ahí vive la sesión de Kommo, que el propio navegador mantiene
// renovada. El inicio de sesión lo hace una persona desde la "vista remota", que transmite la
// pantalla del navegador y reenvía clics y teclado; así funcionan reCAPTCHA, el código MFA y
// "Continuar con Google" igual que en un navegador normal.

const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { KommoClient } = require('./client');
const { InstanceConfig } = require('./webhooks');

const { SKIN_SCRIPT } = require('./login-skin');
const LOGIN_URL = 'https://www.kommo.com/es/login/';
const ACCOUNT_RE = /^https:\/\/(?!www\.)([a-z0-9-]+)\.kommo\.com\//i;
const VIEWPORT = { width: 1280, height: 800 };
const KEEPALIVE_MS = 20 * 60_000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

class Instance extends EventEmitter {
  constructor(manager, name) {
    super();
    this.m = manager;
    this.name = name;
    this.dir = path.join(manager.dataDir, name);
    this.config = new InstanceConfig(this.dir);   // API key propia y webhook
    this.status = 'stopped';     // stopped | starting | login_required | connecting | connected | error
    this.subdomain = null;
    this.error = null;
    this.ctx = null;
    this.page = null;            // página que se ve en la vista remota
    this.client = null;
    this.viewers = 0;
    this.cdp = null;
    this.frameMeta = null;
  }

  info() {
    return { name: this.name, status: this.status, subdomain: this.subdomain, account: this.client && this.client.account ? this.client.account.name : null, error: this.error };
  }

  _set(status, extra = {}) {
    this.status = status;
    Object.assign(this, extra);
    this.emit('status', this.info());
  }

  async start() {
    if (this.ctx) return this.info();
    this._set('starting', { error: null });
    fs.mkdirSync(path.join(this.dir, 'browser'), { recursive: true });
    this.ctx = await this.m.launch(path.join(this.dir, 'browser'), { headless: this.m.headless, viewport: VIEWPORT, locale: 'es-ES' });
    await this._restoreCookies();
    await this.ctx.addInitScript(SKIN_SCRIPT);   // muestra solo el formulario de acceso en la vista remota
    this.ctx.on('page', (p) => this._usePage(p));   // ventanas emergentes (p. ej. Google) pasan a la vista
    this.ctx.on('close', () => { this.ctx = null; if (this.status !== 'stopped') this._set('stopped'); });
    this._usePage(this.ctx.pages()[0] || await this.ctx.newPage());
    // Con una sesión guardada se abre directamente la cuenta: el login de www.kommo.com, con sesión
    // activa, se queda en "Seleccionar una cuenta" y la instancia parecería desconectada.
    let saved = null; try { saved = JSON.parse(fs.readFileSync(path.join(this.dir, 'instance.json'), 'utf8')).subdomain; } catch { /* sin sesión previa */ }
    const home = saved && /^[a-z0-9-]+$/i.test(saved) ? `https://${saved}.kommo.com/` : LOGIN_URL;
    await this.page.goto(home, { waitUntil: 'domcontentloaded' }).catch(() => {});
    if (home !== LOGIN_URL && !ACCOUNT_RE.test(this.page.url())) await this.page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await this._check();
    this.keepalive = setInterval(() => this._keepalive().catch(() => {}), KEEPALIVE_MS);
    this.cookieTimer = setInterval(() => this._saveCookies().catch(() => {}), 60_000);
    return this.info();
  }

  // ---------- Registro del flujo de acceso (para documentar el protocolo; sin secretos) ----------

  _traceAuth(p) {
    if (!this.m.captureDir) return;
    const AUTH = /kommo\.com\/(?:[a-z]{2}\/)?(?:oauth2?|login|logout|v3\/account|account|auth|sso|passkey)|accounts\.google\.com|kommo\.com\/?(?:\?|$)/i;
    const SECRET = /pass(word)?|recaptcha|csrf|token|code|secret|otp|session|cookie|auth/i;
    const redactForm = (body) => {
      if (!body) return body;
      try { const j = JSON.parse(body); return JSON.stringify(redactObj(j)); } catch { /* no JSON */ }
      try {
        const u = new URLSearchParams(body);
        for (const [k] of u) if (SECRET.test(k) && !/username|email/i.test(k)) u.set(k, '[redactado]');
        for (const [k, v] of u) if (/username|email/i.test(k)) u.set(k, v.replace(/^(.).*(@.*)$/, '$1***$2'));
        return u.toString();
      } catch { return '[cuerpo omitido]'; }
    };
    const redactObj = (o) => {
      if (Array.isArray(o)) return o.map(redactObj);
      if (o && typeof o === 'object') {
        return Object.fromEntries(Object.entries(o).map(([k, v]) => [k,
          /username|email|login/i.test(k) && typeof v === 'string' ? v.replace(/^(.).*(@.*)$/, '$1***$2')
            : SECRET.test(k) && typeof v !== 'object' ? '[redactado]' : redactObj(v)]));
      }
      return typeof o === 'string' && o.length > 40 && /^[\w.-]+$/.test(o) ? '[valor largo]' : o;
    };
    const log = (this.authLog = this.authLog || []);
    p.on('request', (r) => {
      const url = r.url();
      if (!AUTH.test(url) || (r.method() === 'GET' && r.resourceType() !== 'document')) return;
      log.push({ t: Date.now(), kind: 'request', method: r.method(), type: r.resourceType(), url: url.replace(/([?&](?:code|state|token|access_token)=)[^&]+/gi, '$1[redactado]'), body: redactForm(r.postData()) });
    });
    p.on('response', async (r) => {
      const req = r.request(); const url = r.url();
      if (!AUTH.test(url) || (req.method() === 'GET' && req.resourceType() !== 'document')) return;
      const h = await r.allHeaders().catch(() => ({}));
      const setCookie = (await r.headersArray().catch(() => [])).filter((x) => x.name.toLowerCase() === 'set-cookie').map((x) => x.value.split('=')[0] + ' (' + (x.value.match(/domain=[^;]+/i) || ['host'])[0] + ')');
      let body;
      if (/json/.test(h['content-type'] || '')) body = await r.json().then(redactObj).catch(() => undefined);
      log.push({ t: Date.now(), kind: 'response', status: r.status(), url: url.replace(/([?&](?:code|state|token|access_token)=)[^&]+/gi, '$1[redactado]'), location: h.location ? h.location.replace(/([?&](?:code|state|token|access_token)=)[^&]+/gi, '$1[redactado]') : undefined, setCookie: setCookie.length ? setCookie : undefined, body });
    });
  }

  _saveAuthLog() {
    if (!this.authLog || !this.authLog.length || !this.m.captureDir) return;
    fs.mkdirSync(this.m.captureDir, { recursive: true });
    const f = path.join(this.m.captureDir, `login-${this.name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(f, JSON.stringify(this.authLog, null, 2));
    console.log(`[${this.name}] flujo de acceso guardado en ${f}`);
    this.authLog = [];
  }

  _usePage(p) {
    const previous = this.page;
    this.page = p;
    this._traceAuth(p);
    p.on('framenavigated', (f) => { if (f === p.mainFrame()) this._check().catch(() => {}); });
    p.on('close', () => {
      if (this.page !== p) return;
      const rest = this.ctx ? this.ctx.pages().filter((x) => x !== p) : [];
      if (rest.length) this._usePage(rest[rest.length - 1]);
    });
    if (this.viewers && previous !== p) this._restartScreencast().catch(() => {});
  }

  /** Mira dónde está el navegador: en la pantalla de acceso o ya dentro de una cuenta. */
  async _check() {
    if (!this.ctx) return;
    const pages = this.ctx.pages();
    for (const p of pages) {
      const m = ACCOUNT_RE.exec(p.url());
      if (!m) continue;
      // Con la sesión caducada, la cuenta muestra su propio formulario de acceso (#page_auth_holder).
      await p.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
      const loginForm = await p.$('#page_auth_holder').then((h) => h && h.isVisible()).catch(() => false);
      if (!loginForm) return this._connect(m[1].toLowerCase());
    }
    if (this.status === 'connected' || this.status === 'connecting') {
      console.log(`[${this.name}] la cuenta ya no está abierta en el navegador: ${pages.map((p) => p.url().split('?')[0]).join(' | ') || '(sin pestañas)'}`);
      this._dropClient();
    }
    if (this.status !== 'login_required') this._set('login_required', { subdomain: null });
  }

  async _connect(subdomain) {
    if ((this.status === 'connected' || this.status === 'connecting') && this.subdomain === subdomain) return;
    this._dropClient();
    this._set('connecting', { subdomain });
    const client = new KommoClient({ subdomain, cookie: () => this.cookieHeader(subdomain) });
    this.client = client;
    for (const ev of ['message', 'sent', 'typing', 'delivery', 'talk']) client.on(ev, (d) => this.emit('event', ev, d));
    client.on('status', (s) => this.emit('event', 'socket', s));
    client.on('error', (e) => this.emit('event', 'error', { message: e.message }));
    client.on('auth_failed', () => this._keepalive().catch(() => {}));
    try {
      await client.connect();
      if (this.client !== client) return;
      this._set('connected', { error: null });
      this._saveAuthLog();
      this._saveCookies().catch(() => {});
      fs.writeFileSync(path.join(this.dir, 'instance.json'), JSON.stringify({ subdomain, connectedAt: Date.now() }));
      // Tras el acceso, deja una sola pestaña en la cuenta: el propio Kommo renueva ahí la sesión.
      for (const p of this.ctx.pages()) if (!ACCOUNT_RE.test(p.url())) await p.close().catch(() => {});
    } catch (e) {
      if (this.client === client) this._set('error', { error: e.message });
    }
  }

  _dropClient() {
    if (this.client) { this.client.removeAllListeners(); this.client.close(); this.client = null; }
  }

  // Chrome no conserva las cookies "de sesión" (sin caducidad) al cerrarse, y Kommo usa varias.
  // Se guardan en data/instances/<nombre>/cookies.json y se restauran al arrancar.
  get _cookieFile() { return path.join(this.dir, 'cookies.json'); }

  async _saveCookies() {
    if (!this.ctx || this.status !== 'connected') return;
    const all = (await this.ctx.cookies()).filter((c) => /(^|\.)kommo\.com$/i.test(c.domain.replace(/^\./, '')));
    fs.writeFileSync(this._cookieFile, JSON.stringify(all), { mode: 0o600 });
  }

  async _restoreCookies() {
    let saved; try { saved = JSON.parse(fs.readFileSync(this._cookieFile, 'utf8')); } catch { return; }
    const now = Date.now() / 1000;
    const valid = saved.filter((c) => c.expires === -1 || c.expires > now);
    if (valid.length) await this.ctx.addCookies(valid).catch(() => {});
  }

  /** Cookies actuales del navegador para la cuenta (y para ws.kommo.com). */
  async cookieHeader(subdomain = this.subdomain) {
    if (!this.ctx) throw new Error('La instancia no está iniciada');
    const jar = new Map();
    for (const c of await this.ctx.cookies([`https://${subdomain}.kommo.com/`, 'https://ws.kommo.com/'])) jar.set(c.name, c.value);
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Recarga la cuenta para que Kommo renueve la sesión; si caducó, vuelve a pedir acceso. */
  async _keepalive() {
    if (!this.ctx || !this.page) return;
    if (this.subdomain && ACCOUNT_RE.test(this.page.url())) {
      await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    }
    await this._check();
  }

  async logout() {
    this._dropClient();
    if (this.ctx) {
      if (this.subdomain) await this.page.goto(`https://${this.subdomain}.kommo.com/logout/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await this.ctx.clearCookies();
      await this.page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
    }
    for (const f of ['instance.json', 'cookies.json']) { try { fs.rmSync(path.join(this.dir, f), { force: true }); } catch { /* nada */ } }
    this._set('login_required', { subdomain: null });
    return this.info();
  }

  async stop() {
    clearInterval(this.keepalive);
    clearInterval(this.cookieTimer);
    clearInterval(this.focusTimer);
    await this._saveCookies().catch(() => {});
    this._dropClient();
    this._set('stopped');
    if (this.ctx) { const ctx = this.ctx; this.ctx = null; await ctx.close().catch(() => {}); }
  }

  // ---------- Vista remota ----------

  async addViewer() {
    this.viewers++;
    if (this.viewers === 1) { await this._restartScreencast(); this._watchFocus(); }
    else if (this.lastFrame) this.emit('frame', this.lastFrame, { ...this.frameMeta, focus: this.focus });
  }

  async removeViewer() {
    this.viewers = Math.max(0, this.viewers - 1);
    if (!this.viewers) { clearInterval(this.focusTimer); this.focusTimer = null; }
    if (!this.viewers && this.cdp) { const c = this.cdp; this.cdp = null; await c.send('Page.stopScreencast').catch(() => {}); await c.detach().catch(() => {}); }
  }

  async _restartScreencast() {
    if (this.cdp) { const c = this.cdp; this.cdp = null; await c.detach().catch(() => {}); }
    if (!this.page || !this.viewers) return;
    const cdp = await this.ctx.newCDPSession(this.page);
    this.cdp = cdp;
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      this.frameMeta = { width: metadata.deviceWidth, height: metadata.deviceHeight };
      this.lastFrame = data;
      this.emit('frame', data, { ...this.frameMeta, focus: this.focus });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  }

  /**
   * Zona de la página que debe ver el usuario (la tarjeta del formulario de acceso; ver login-skin.js).
   * null = página completa. Si cambia, se reenvía el último fotograma con la zona nueva.
   */
  _watchFocus() {
    clearInterval(this.focusTimer);
    this.focus = null;
    this.focusTimer = setInterval(async () => {
      if (!this.page || !this.viewers) return;
      const f = await this.page.evaluate(() => (window.__kopFocus ? window.__kopFocus() : null)).catch(() => undefined);
      if (f === undefined || JSON.stringify(f) === JSON.stringify(this.focus)) return;
      this.focus = f;
      if (this.lastFrame) this.emit('frame', this.lastFrame, { ...this.frameMeta, focus: f });
    }, 350);
  }

  /** Entrada desde la vista remota. Coordenadas en píxeles de la página. */
  async input(ev) {
    const p = this.page;
    if (!p) return;
    const x = Number(ev.x) || 0; const y = Number(ev.y) || 0;
    switch (ev.type) {
      case 'click': await p.mouse.click(x, y, { clickCount: ev.double ? 2 : 1 }); break;
      case 'move': await p.mouse.move(x, y); break;
      case 'wheel': await p.mouse.move(x, y); await p.mouse.wheel(Number(ev.dx) || 0, Number(ev.dy) || 0); break;
      case 'text': if (ev.text) await p.keyboard.insertText(String(ev.text).slice(0, 2000)); break;
      case 'key': if (/^[A-Za-z0-9+]{1,40}$/.test(String(ev.key))) await p.keyboard.press(String(ev.key)); break;
      case 'back': await p.goBack().catch(() => {}); break;
      case 'reload': await p.reload().catch(() => {}); break;
      case 'home': await p.goto(LOGIN_URL).catch(() => {}); break;
      default: break;
    }
  }
}

class SessionManager extends EventEmitter {
  constructor({ dataDir, headless = true, captureDir = null }) {
    super();
    this.dataDir = dataDir;
    this.captureDir = captureDir;
    this.headless = headless;
    this.instances = new Map();
    this.channel = undefined;    // canal de navegador que funcionó en este equipo
    fs.mkdirSync(dataDir, { recursive: true });
  }

  /**
   * Abre un perfil persistente. Prueba, en orden: BROWSER_CHANNEL, Chromium completo, Google Chrome,
   * Microsoft Edge y, por último, el Chromium "headless shell" de Playwright. Recuerda el que funcionó.
   */
  async launch(dir, opts) {
    const order = this.channel !== undefined ? [this.channel] : [process.env.BROWSER_CHANNEL || null, 'chromium', 'chrome', 'msedge', undefined]
      .filter((c, i, a) => c !== null && a.indexOf(c) === i);
    let last;
    for (const channel of order) {
      try {
        const ctx = await chromium.launchPersistentContext(dir, { ...opts, ...(channel ? { channel } : {}) });
        if (this.channel === undefined) { this.channel = channel; console.log(`[navegador] ${channel || 'chromium-headless-shell'}`); }
        return ctx;
      } catch (e) { last = e; }
    }
    throw new Error('No se pudo abrir ningún navegador: ' + String(last && last.message).split(/\r?\n/)[0]);
  }

  /** Arranca las instancias guardadas (las que ya iniciaron sesión vuelven solas). */
  async restore() {
    for (const name of fs.readdirSync(this.dataDir)) {
      if (!NAME_RE.test(name) || !fs.statSync(path.join(this.dataDir, name)).isDirectory()) continue;
      this.create(name).start().catch((e) => console.warn(`[${name}]`, e.message));
    }
  }

  create(name) {
    if (!NAME_RE.test(String(name || ''))) throw Object.assign(new Error('Nombre de instancia inválido (letras, números, - y _; máx. 40)'), { status: 400 });
    if (this.instances.has(name)) return this.instances.get(name);
    const inst = new Instance(this, name);
    inst.on('status', (s) => this.emit('status', s));
    inst.on('event', (ev, data) => this.emit('event', name, ev, data));
    this.instances.set(name, inst);
    return inst;
  }

  get(name) {
    const inst = this.instances.get(name);
    if (!inst) throw Object.assign(new Error(`No existe la instancia "${name}"`), { status: 404 });
    return inst;
  }

  /** Cliente listo para usar; error claro si la instancia aún no tiene sesión. */
  client(name) {
    const inst = this.get(name);
    if (inst.status !== 'connected' || !inst.client) {
      throw Object.assign(new Error(`La instancia "${name}" no está conectada (estado: ${inst.status}). Inicia sesión desde la vista remota.`), { status: 409 });
    }
    return inst.client;
  }

  list() { return [...this.instances.values()].map((i) => i.info()); }

  async remove(name) {
    const inst = this.get(name);
    await inst.stop();
    this.instances.delete(name);
    fs.rmSync(inst.dir, { recursive: true, force: true });
  }

  async closeAll() { await Promise.all([...this.instances.values()].map((i) => i.stop())); }
}

module.exports = { SessionManager, Instance };
