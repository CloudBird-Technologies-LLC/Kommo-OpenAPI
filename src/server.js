'use strict';

// Servidor HTTP de Kommo OpenAPI.
//  - Instancias: cada una con su propio navegador y su sesión de Kommo (inicio de sesión por vista remota).
//  - Chats: enviar, historial, "escribiendo".
//  - Eventos en vivo por SSE y webhooks (global y por instancia).
//  - Acceso: cuenta de administrador (panel, creada en la configuración inicial), API key global
//    (integraciones) y una clave por instancia (solo su instancia).
//  - Panel de administración en /manager, con asistente de instalación y documentación interactiva.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { SessionManager } = require('./sessions');
const { KommoError } = require('./client');
const { EVENTS } = require('./webhooks');
const { AdminStore } = require('./admin');

try { process.loadEnvFile(); } catch { /* sin .env: se usan las variables del entorno */ }

const { API_KEY, WEBHOOK_URL } = process.env;
const PORT = Number(process.env.PORT) || 3790;
// URL pública para los enlaces de acceso. Si no se define, se deduce de cada petición
// (cabeceras X-Forwarded-* del proxy de Easypanel, Coolify, Dokploy, CapRover, Traefik…).
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  return /^[\w.-]+(:\d+)?$/.test(host) ? `${proto === 'https' ? 'https' : 'http'}://${host}` : `http://localhost:${PORT}`;
}
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'instances'));
const LOGIN_LINK_MS = 15 * 60_000;
// API_KEY en el entorno es opcional: si se define (≥16 caracteres), funciona como una clave global más.
const ENV_KEY = API_KEY && API_KEY.length >= 16 && !API_KEY.startsWith('cambia-esto') ? API_KEY : null;

const admin = new AdminStore(path.dirname(DATA_DIR));
if (!admin.configured) {
  console.log('\n  ╭──────────────────────────────────────────────────────────────╮');
  console.log('  │  Kommo OpenAPI todavía no está configurado.                  │');
  console.log('  │  Abre /manager y usa este código de instalación:             │');
  console.log(`  │      ${admin.setupCode.padEnd(56)}│`);
  console.log('  ╰──────────────────────────────────────────────────────────────╯\n');
}

const sessions = new SessionManager({
  dataDir: DATA_DIR,
  headless: process.env.HEADLESS !== 'false',
  captureDir: process.env.CAPTURE_AUTH === 'true' ? path.join(__dirname, '..', 'captures') : null,
});
const sse = new Map();        // instancia → Set(res)
const loginLinks = new Map(); // token → { name, expires }
const VIEWER_HTML = fs.readFileSync(path.join(__dirname, 'public', 'login.html'), 'utf8');
const MANAGER_HTML = fs.readFileSync(path.join(__dirname, 'public', 'manager.html'), 'utf8');

// ---------- Eventos → SSE y webhook ----------

function publish(instance, event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify({ instance, ...((data && typeof data === 'object') ? data : { value: data }) })}\n\n`;
  for (const res of sse.get(instance) || []) res.write(line);
  if (!EVENTS.includes(event)) return; // socket / error: solo SSE
  if (WEBHOOK_URL) {
    fetch(WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instance, event, data, at: Date.now() }) })
      .catch((e) => console.warn('[webhook global]', e.message));
  }
  const inst = sessions.instances.get(instance);
  if (inst) inst.config.deliver(instance, event, data).then((r) => { if (r && r.error) console.warn(`[webhook ${instance}] ${event}: ${r.error}`); });
}

sessions.on('event', (name, ev, data) => {
  publish(name, ev, data);
  if (ev === 'message') console.log(`[${name}] ${data.from && data.from.name}: ${data.text}`);
});
sessions.on('status', (s) => { publish(s.name, 'instance', s); console.log(`[${s.name}] ${s.status}${s.subdomain ? ` · ${s.subdomain}` : ''}${s.error ? ` · ${s.error}` : ''}`); });

// ---------- Utilidades HTTP ----------

// Clave en "Authorization: Bearer <clave>" o en la cabecera "apikey".
const keyOf = (req) => String(req.headers.apikey || '').trim() || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
const same = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = (req, name) => { const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : null; };
const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '').startsWith('https') || !!req.socket.encrypted;
const sessionCookie = (req, token, maxAge) => `kop_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

/**
 * → { admin: true, via } con la sesión del panel o una clave global; { instance } con la clave de una
 * instancia; o null. La sesión por cookie exige la cabecera X-KOP-Panel en métodos que modifican (CSRF).
 */
function identify(req) {
  const key = keyOf(req);
  if (key) {
    if (ENV_KEY && same(key, ENV_KEY)) return { admin: true, via: 'key' };
    if (admin.apiKey && same(key, admin.apiKey)) return { admin: true, via: 'key' };
    for (const inst of sessions.instances.values()) if (same(key, inst.config.apiKey)) return { admin: false, instance: inst.name, via: 'key' };
    return null;
  }
  const s = admin.session(cookieOf(req, 'kop_session'));
  if (s && (req.method === 'GET' || req.headers['x-kop-panel'] === '1')) return { admin: true, via: 'session', user: s.user };
  return null;
}
const forbidden = () => Object.assign(new Error('Esta clave no tiene acceso a ese recurso'), { status: 403 });
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const readJson = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1e6) { reject(new KommoError('Cuerpo demasiado grande', 413)); req.destroy(); } });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new KommoError('JSON inválido', 400)); } });
});

function loginLink(name, req) {
  for (const [t, l] of loginLinks) if (l.expires < Date.now()) loginLinks.delete(t);
  const token = crypto.randomBytes(24).toString('base64url');
  loginLinks.set(token, { name, expires: Date.now() + LOGIN_LINK_MS });
  return { url: `${baseUrl(req)}/login/${token}`, expiresInSeconds: LOGIN_LINK_MS / 1000 };
}
const linkFor = (token) => { const l = loginLinks.get(token); return l && l.expires > Date.now() ? l : null; };

// ---------- Rutas ----------
// [método, patrón, manejador(req, params, url, who), soloAdmin]
// Las rutas /instances/:name/… aceptan también la clave de esa instancia, salvo las marcadas soloAdmin.
const routes = [
  ['GET', /^\/instances$/, (req, p, url, who) => (who.admin ? sessions.list() : [sessions.get(who.instance).info()])],

  ['POST', /^\/instances$/, async (req) => {
    const { name } = await readJson(req);
    const inst = sessions.create(name);
    await inst.start();
    return { ...inst.info(), apiKey: inst.config.apiKey, ...(inst.status === 'connected' ? {} : { login: loginLink(inst.name, req) }) };
  }, true],

  ['GET', /^\/instances\/([^/]+)$/, (req, [name]) => sessions.get(name).info()],

  ['POST', /^\/instances\/([^/]+)\/login$/, async (req, [name]) => {
    const inst = sessions.get(name);
    if (!inst.ctx) await inst.start();
    return { ...inst.info(), login: loginLink(name, req) };
  }],

  ['POST', /^\/instances\/([^/]+)\/logout$/, (req, [name]) => sessions.get(name).logout()],

  ['DELETE', /^\/instances\/([^/]+)$/, async (req, [name]) => { await sessions.remove(name); return { ok: true }; }, true],

  // Clave de la instancia
  ['GET', /^\/instances\/([^/]+)\/apikey$/, (req, [name]) => ({ apiKey: sessions.get(name).config.apiKey })],
  ['POST', /^\/instances\/([^/]+)\/apikey$/, (req, [name]) => ({ apiKey: sessions.get(name).config.regenerateKey() }), true],

  // Webhook de la instancia
  ['GET', /^\/instances\/([^/]+)\/webhook$/, (req, [name]) => ({ ...sessions.get(name).config.webhook, availableEvents: EVENTS })],
  ['PUT', /^\/instances\/([^/]+)\/webhook$/, async (req, [name]) => sessions.get(name).config.setWebhook(await readJson(req))],
  ['POST', /^\/instances\/([^/]+)\/webhook\/test$/, (req, [name]) => sessions.get(name).config.deliver(name, 'test', { message: 'Webhook de prueba de Kommo OpenAPI' }, { force: true })],
  ['GET', /^\/instances\/([^/]+)\/webhook\/logs$/, (req, [name]) => sessions.get(name).config.log],

  // Datos para el panel
  ['GET', /^\/whoami$/, (req, p, url, who) => ({ admin: who.admin, instance: who.instance || null, via: who.via, user: who.user || null })],

  // Ajustes del servidor (solo administrador)
  ['GET', /^\/settings$/, () => ({ username: admin.username, apiKey: admin.apiKey, envKey: !!ENV_KEY }), true],
  ['POST', /^\/settings\/apikey$/, () => ({ apiKey: admin.regenerateKey() }), true],
  ['POST', /^\/settings\/password$/, async (req, p, url, who) => {
    if (who.via !== 'session') throw Object.assign(new Error('Cambia la contraseña desde el panel'), { status: 403 });
    admin.changePassword(await readJson(req));
    return { ok: true, relogin: true };
  }, true],
  ['GET', /^\/meta$/, (req) => ({ version: require('../package.json').version, events: EVENTS, publicUrl: baseUrl(req), globalWebhook: !!WEBHOOK_URL })],

  ['POST', /^\/instances\/([^/]+)\/messages$/, async (req, [name]) => {
    const b = await readJson(req);
    return sessions.client(name).sendText({ talkId: b.talk_id, chatId: b.chat_id, text: b.text, silent: !!b.silent });
  }],

  ['POST', /^\/instances\/([^/]+)\/typing$/, async (req, [name]) => {
    const b = await readJson(req);
    return sessions.client(name).typing({ talkId: b.talk_id, chatId: b.chat_id });
  }],

  ['GET', /^\/instances\/([^/]+)\/chats\/([0-9a-f-]{36})\/messages$/i, (req, [name, chatId], url) =>
    sessions.client(name).messages(chatId, { limit: Math.min(100, Number(url.searchParams.get('limit')) || 20) })],

  ['GET', /^\/instances\/([^/]+)\/talks\/(\d+)$/, (req, [name, talkId]) => sessions.client(name).talk(talkId)],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, instances: sessions.list().length });

    // Panel de administración (la clave se pide dentro del panel)
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/manager')) {
      if (url.pathname === '/') { res.writeHead(302, { Location: '/manager' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:" });
      return res.end(MANAGER_HTML);
    }

    // ---------- Instalación y acceso al panel (públicas) ----------
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (req.method === 'GET' && url.pathname === '/setup/status') return send(res, 200, { configured: admin.configured });
    if (req.method === 'POST' && url.pathname === '/setup') {
      const r = admin.setup(await readJson(req));
      console.log(`[admin] configuración inicial completada · usuario ${r.username}`);
      res.setHeader('Set-Cookie', sessionCookie(req, admin.createSession(), 12 * 3600)); // queda dentro del panel
      return send(res, 200, { ok: true, username: r.username, apiKey: r.apiKey });
    }
    if (req.method === 'POST' && url.pathname === '/auth/login') {
      const token = admin.login(await readJson(req), ip);
      res.setHeader('Set-Cookie', sessionCookie(req, token, 12 * 3600));
      return send(res, 200, { ok: true, user: admin.username });
    }
    if (req.method === 'POST' && url.pathname === '/auth/logout') {
      admin.logout(cookieOf(req, 'kop_session'));
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      return send(res, 200, { ok: true });
    }

    // Vista remota de inicio de sesión: el enlace de un solo uso hace de credencial.
    const view = url.pathname.match(/^\/login\/([\w-]{20,})$/);
    if (req.method === 'GET' && view) {
      const l = linkFor(view[1]);
      if (!l) { res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Enlace caducado. Pide otro con POST /instances/:name/login'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
      return res.end(VIEWER_HTML.replaceAll('{{INSTANCE}}', l.name.replace(/[^\w-]/g, '')));
    }

    const who = identify(req);
    if (!who) return send(res, 401, { ok: false, error: 'API key inválida' });
    const scoped = url.pathname.match(/^\/instances\/([^/]+)/);
    if (!who.admin && (!scoped || decodeURIComponent(scoped[1]) !== who.instance)) {
      if (!(req.method === 'GET' && url.pathname === '/instances') && !['/meta', '/whoami'].includes(url.pathname)) throw forbidden();
    }

    const ev = url.pathname.match(/^\/instances\/([^/]+)\/events$/);
    if (req.method === 'GET' && ev) {
      const inst = sessions.get(ev[1]);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: instance\ndata: ${JSON.stringify(inst.info())}\n\n`);
      if (!sse.has(inst.name)) sse.set(inst.name, new Set());
      sse.get(inst.name).add(res);
      const keep = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => { clearInterval(keep); sse.get(inst.name).delete(res); });
      return;
    }

    for (const [method, re, fn, adminOnly] of routes) {
      const m = req.method === method && url.pathname.match(re);
      if (!m) continue;
      if (adminOnly && !who.admin) throw forbidden();
      return send(res, 200, await fn(req, m.slice(1).map(decodeURIComponent), url, who));
    }
    return send(res, 404, { ok: false, error: 'Ruta no encontrada' });
  } catch (e) {
    const status = e.status >= 400 && e.status < 600 ? e.status : 500;
    return send(res, status, { ok: false, error: e.message, detail: e.body });
  }
});

// WebSocket de la vista remota: imágenes del navegador → cliente; clics y teclas → navegador.
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const m = new URL(req.url, 'http://localhost').pathname.match(/^\/login\/([\w-]{20,})\/ws$/);
  const l = m && linkFor(m[1]);
  if (!l) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, async (ws) => {
    let inst;
    try { inst = sessions.get(l.name); if (!inst.ctx) await inst.start(); } catch (e) { ws.close(1011, e.message.slice(0, 100)); return; }
    const onFrame = (data, meta) => ws.readyState === 1 && ws.bufferedAmount < 2e6 && ws.send(JSON.stringify({ t: 'frame', data, meta }));
    const onStatus = (s) => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'status', ...s }));
    inst.on('frame', onFrame);
    inst.on('status', onStatus);
    onStatus(inst.info());
    await inst.addViewer().catch(() => {});
    ws.on('message', (raw) => {
      if (!linkFor(m[1])) { ws.close(4001, 'enlace caducado'); return; }
      let ev; try { ev = JSON.parse(String(raw)); } catch { return; }
      inst.input(ev).catch(() => {});
    });
    ws.on('close', () => { inst.off('frame', onFrame); inst.off('status', onStatus); inst.removeViewer().catch(() => {}); });
  });
});

sessions.restore().then(() => server.listen(PORT, () => console.log(`Kommo OpenAPI en ${PUBLIC_URL || `http://localhost:${PORT}`} · panel en /manager · datos en ${DATA_DIR}`)));

const shutdown = async () => { await sessions.closeAll(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
