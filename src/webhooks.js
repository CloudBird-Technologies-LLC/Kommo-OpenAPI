'use strict';

// Configuración por instancia (data/instances/<nombre>/config.json) y envío de webhooks salientes.
//  - apiKey: clave propia de la instancia (solo da acceso a /instances/<nombre>/…).
//  - webhook: { enabled, url, events[], byEvents, headers{}, secret }
//      byEvents → se envía a <url>/<evento> (como "webhook por eventos" en otras APIs).
//      secret   → firma HMAC-SHA256 del cuerpo en la cabecera X-Kommo-OpenAPI-Signature: sha256=<hex>.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const EVENTS = ['message', 'sent', 'typing', 'delivery', 'talk', 'instance'];
const LOG_SIZE = 100;
const TIMEOUT_MS = 10_000;

const newKey = () => 'kop_' + crypto.randomBytes(24).toString('base64url');

function defaults() {
  return { apiKey: newKey(), webhook: { enabled: false, url: '', events: [...EVENTS], byEvents: false, headers: {}, secret: '' } };
}

class InstanceConfig {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.dir = dir;
    this.log = [];      // últimas entregas de webhook (memoria)
    this.data = this._load();
  }

  _load() {
    const base = defaults();
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { ...base, ...saved, webhook: { ...base.webhook, ...(saved.webhook || {}) } };
    } catch {
      this.data = base;
      this._save(base);
      return base;
    }
  }

  _save(data = this.data) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  get apiKey() { return this.data.apiKey; }

  regenerateKey() { this.data.apiKey = newKey(); this._save(); return this.data.apiKey; }

  get webhook() { return this.data.webhook; }

  /** Valida y guarda la configuración del webhook. */
  setWebhook(input = {}) {
    const w = { ...this.data.webhook };
    if ('enabled' in input) w.enabled = !!input.enabled;
    if ('url' in input) {
      const url = String(input.url || '').trim();
      if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw Object.assign(new Error('La URL del webhook debe empezar por http:// o https://'), { status: 400 });
      w.url = url;
    }
    if ('events' in input) {
      if (!Array.isArray(input.events)) throw Object.assign(new Error('events debe ser una lista'), { status: 400 });
      const bad = input.events.filter((e) => !EVENTS.includes(e));
      if (bad.length) throw Object.assign(new Error(`Eventos desconocidos: ${bad.join(', ')}. Válidos: ${EVENTS.join(', ')}`), { status: 400 });
      w.events = [...new Set(input.events)];
    }
    if ('byEvents' in input) w.byEvents = !!input.byEvents;
    if ('secret' in input) w.secret = String(input.secret || '').slice(0, 200);
    if ('headers' in input) {
      const h = input.headers || {};
      if (typeof h !== 'object' || Array.isArray(h)) throw Object.assign(new Error('headers debe ser un objeto { "Nombre": "valor" }'), { status: 400 });
      w.headers = Object.fromEntries(Object.entries(h).filter(([k]) => /^[A-Za-z0-9-]{1,64}$/.test(k)).map(([k, v]) => [k, String(v).slice(0, 500)]));
    }
    if (w.enabled && !w.url) throw Object.assign(new Error('Para activar el webhook indica una URL'), { status: 400 });
    this.data.webhook = w;
    this._save();
    return w;
  }

  /** Envía un evento si el webhook está activo y suscrito a él. */
  async deliver(instance, event, data, { force = false } = {}) {
    const w = this.data.webhook;
    if (!force && (!w.enabled || !w.url || !w.events.includes(event))) return null;
    if (!w.url) throw Object.assign(new Error('El webhook no tiene URL'), { status: 400 });
    const url = w.byEvents ? `${w.url.replace(/\/$/, '')}/${event}` : w.url;
    const body = JSON.stringify({ instance, event, data, at: Date.now() });
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Kommo-OpenAPI-Webhook/1.0', ...w.headers };
    if (w.secret) headers['X-Kommo-OpenAPI-Signature'] = 'sha256=' + crypto.createHmac('sha256', w.secret).update(body).digest('hex');
    const entry = { at: Date.now(), event, url, status: null, ms: null, error: null };
    const t0 = Date.now();
    try {
      const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      entry.status = r.status;
      if (!r.ok) entry.error = `HTTP ${r.status}`;
    } catch (e) {
      entry.error = e.name === 'TimeoutError' ? 'Tiempo de espera agotado' : e.message;
    }
    entry.ms = Date.now() - t0;
    this.log.unshift(entry);
    if (this.log.length > LOG_SIZE) this.log.length = LOG_SIZE;
    return entry;
  }
}

module.exports = { InstanceConfig, EVENTS };
