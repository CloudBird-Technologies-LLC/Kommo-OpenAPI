'use strict';

// Cliente de chats de Kommo: sesión del CRM (cookie) → token de amojo → enviar, historial, escribiendo.
// Protocolo documentado en docs/protocol.md.

const { EventEmitter } = require('events');
const { Realtime } = require('./realtime');

const AMOJO = 'https://amojo.kommo.com';
const STAND = 'stand=v16';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

class KommoError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

/** Normaliza un mensaje de amojo (historial, respuesta de envío o evento message_created). */
function normalizeMessage(m) {
  const author = m.author || {};
  const fromClient = author.origin && author.origin !== 'amocrm';
  let phone = null;
  const profileOf = fromClient ? author : m.recipient || {};
  try { phone = JSON.parse(profileOf.origin_profile || '{}').profile?.phone || null; } catch { /* sin perfil */ }
  const body = m.message || {};
  return {
    id: m.id,
    chatId: m.chat_id,
    talkId: m.dialog ? m.dialog.id : null,
    direction: fromClient ? 'in' : 'out',
    type: body.type || 'text',
    text: m.text ?? body.text ?? '',
    media: body.media || null,
    fileName: body.media_file_name || null,
    duration: body.media_duration || null,
    from: { id: author.id, name: author.full_name || author.name, origin: author.origin, phone: fromClient ? phone : null },
    to: m.recipient ? { id: m.recipient.id, name: m.recipient.full_name || m.recipient.name, origin: m.recipient.origin, phone: fromClient ? null : phone } : null,
    deliveryStatus: m.delivery_status ?? null,
    createdAt: m.msec_created_at || (m.created_at ? m.created_at * 1000 : null),
  };
}

class KommoClient extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.subdomain   micuenta (de micuenta.kommo.com)
   * @param {string|(() => Promise<string>)} o.cookie  cabecera Cookie de una sesión iniciada, o una función que
   *        la devuelve al momento (así la sesión puede vivir en un navegador que la mantiene renovada)
   * @param {string} [o.personaName]  nombre del agente que verá el cliente
   */
  constructor({ subdomain, cookie, personaName, userAgent } = {}) {
    super();
    if (!subdomain || !cookie) throw new Error('KommoClient necesita subdomain y cookie');
    this.subdomain = subdomain;
    this.base = `https://${subdomain}.kommo.com`;
    this.cookie = cookie;
    this.userAgent = userAgent || UA;
    this.personaName = personaName || null;
    this.account = null;   // { id, amojoId, userId, userName }
    this._token = null;    // { token, expiresAt }
    this._talks = new Map();
    this.realtime = null;
  }

  // ---------- HTTP ----------

  async cookieHeader() { return typeof this.cookie === 'function' ? this.cookie() : this.cookie; }

  _headers(extra = {}) {
    return { 'User-Agent': this.userAgent, Origin: this.base, Referer: `${this.base}/`, ...extra };
  }

  async crm(path, { method = 'GET', body, form } = {}) {
    const headers = this._headers({ Cookie: await this.cookieHeader(), 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' });
    let payload;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(this.base + path, { method, headers, body: payload, redirect: 'manual' });
    if (r.status === 204) return null;
    if (r.status === 401 || (r.status >= 300 && r.status < 400)) {
      this.emit('auth_failed', { status: r.status, path });
      throw new KommoError('La sesión de Kommo no es válida o caducó: vuelve a iniciar sesión', 401);
    }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    if (!r.ok) throw new KommoError(`Kommo ${method} ${path} → HTTP ${r.status}`, r.status, json || text.slice(0, 300));
    return json;
  }

  async token({ force = false } = {}) {
    if (!force && this._token && Date.now() < this._token.expiresAt - 60_000) return this._token.token;
    const j = await this.crm('/ajax/v1/chats/session', { method: 'POST', form: { 'request[chats][session][action]': 'create' } });
    const s = j && j.response && j.response.chats && j.response.chats.session;
    if (!s || !s.access_token) throw new KommoError('No se pudo crear la sesión de chats (amojo)', 500, j);
    this._token = { token: s.access_token, expiresAt: (s.expired_at || 0) * 1000 || Date.now() + 30 * 60_000 };
    return this._token.token;
  }

  async amojo(path, { method = 'GET', body, form, retry = true } = {}) {
    const headers = this._headers({ 'X-Auth-Token': await this.token(), Accept: 'application/json' });
    let payload;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const url = AMOJO + path + (path.includes('?') ? '&' : '?') + STAND;
    const r = await fetch(url, { method, headers, body: payload });
    if (r.status === 401 && retry) { await this.token({ force: true }); return this.amojo(path, { method, body, form, retry: false }); }
    const text = await r.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!r.ok) throw new KommoError(`amojo ${method} ${path} → HTTP ${r.status}`, r.status, json || text.slice(0, 300));
    return json;
  }

  // ---------- Datos ----------

  async init() {
    if (this.account) return this.account;
    const a = await this.crm('/api/v4/account?with=amojo_id');
    let userName = null;
    try { userName = (await this.crm(`/api/v4/users/${a.current_user_id}`)).name; } catch { /* sin permiso para ver usuarios */ }
    this.account = { id: a.id, amojoId: a.amojo_id, userId: a.current_user_id, userName, name: a.name };
    if (!this.personaName) this.personaName = userName || a.name;
    return this.account;
  }

  /** Datos de una conversación del CRM: chat_id, contacto y lead. */
  async talk(talkId) {
    const cached = this._talks.get(Number(talkId));
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.data;
    const t = await this.crm(`/api/v4/talks/${Number(talkId)}`);
    const data = {
      talkId: t.talk_id, chatId: t.chat_id, contactId: t.contact_id,
      entityId: t.entity_id, entityType: t.entity_type, origin: t.origin, sourceId: t.source_id,
    };
    this._talks.set(data.talkId, { at: Date.now(), data });
    return data;
  }

  /** Historial de una conversación (del más reciente al más antiguo). */
  async messages(chatId, { limit = 20, raw = false } = {}) {
    await this.init();
    const list = await this.amojo(`/v1/chats/${this.account.amojoId}/${chatId}/messages?with_video=true&limit=${Number(limit)}`);
    return raw ? list : (list || []).map(normalizeMessage);
  }

  /** UUID del cliente en amojo (necesario para enviar). */
  async recipientOf(chatId) {
    const list = await this.messages(chatId, { limit: 20, raw: true });
    for (const m of list || []) {
      if (m.author && m.author.origin !== 'amocrm') return m.author.id;
      if (m.recipient && m.recipient.origin !== 'amocrm') return m.recipient.id;
    }
    throw new KommoError('No se encontró al cliente en el historial de este chat', 404);
  }

  async _resolve({ talkId, chatId }) {
    if (talkId) return this.talk(talkId);
    if (!chatId) throw new KommoError('Indica talkId o chatId', 400);
    const [m] = await this.messages(chatId, { limit: 1, raw: true });
    const dialog = m && m.dialog && m.dialog.id;
    if (!dialog) throw new KommoError('No se pudo saber a qué conversación pertenece ese chat', 404);
    return this.talk(dialog);
  }

  // ---------- Acciones ----------

  /** Envía un texto a una conversación existente. Devuelve el mensaje creado. */
  async sendText({ talkId, chatId, text, silent = false }) {
    if (!text || !String(text).trim()) throw new KommoError('El texto está vacío', 400);
    await this.init();
    const t = await this._resolve({ talkId, chatId });
    const recipientId = await this.recipientOf(t.chatId);
    const entityType = t.entityType === 'lead' ? 2 : t.entityType === 'contact' ? 1 : 2;
    const res = await this.amojo(`/v1/chats/${this.account.amojoId}/${t.chatId}/messages?with_video=true`, {
      method: 'POST',
      body: {
        silent,
        priority: 'low',
        crm_entity: { id: t.entityId, type: entityType },
        persona_name: this.personaName,
        persona_avatar: 'https://images.kommo.com/frontend/images/interface/avatars/-1.jpeg',
        text: String(text),
        recipient_id: recipientId,
        group_id: null,
        crm_dialog_id: t.talkId,
        crm_contact_id: t.contactId,
        crm_account_id: this.account.id,
        skip_link_shortener: true,
        set_personalization: false,
      },
    });
    return normalizeMessage(res);
  }

  /** Muestra "escribiendo…" (dura ~5 s; repítelo mientras se escribe). */
  async typing({ talkId, chatId }) {
    const t = await this._resolve({ talkId, chatId });
    await this.amojo('/v2/typing', { method: 'POST', body: { chats: [{ chat_id: t.chatId, dialog_id: t.talkId }] } });
    return { ok: true };
  }

  // ---------- Tiempo real ----------

  /** Conecta los WebSockets y empieza a emitir: message, sent, typing, delivery, talk, status. */
  async connect() {
    await this.init();
    await this.token();
    if (!this.realtime) {
      this.realtime = new Realtime(this);
      for (const ev of ['message', 'sent', 'typing', 'delivery', 'talk', 'status', 'error']) {
        this.realtime.on(ev, (p) => this.emit(ev, p));
      }
    }
    await this.realtime.start();
    return this;
  }

  close() { if (this.realtime) this.realtime.stop(); }
}

module.exports = { KommoClient, KommoError, normalizeMessage };
