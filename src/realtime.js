'use strict';

// Tiempo real de Kommo (ver docs/protocol.md §2):
//  - rtm   wss://ws.kommo.com/{subdomain}/v2/rtm  (cookie)  → inbox:talks: mensaje nuevo de cualquier chat
//  - amojo wss://wsjo.kommo.com/ws?k=…  (vía /rtm.start)    → typing, message_created, delivery
// Un mensaje entrante se detecta por rtm (llega siempre) y se completa leyendo el historial
// (texto, adjuntos, teléfono). Se reconecta solo con espera creciente.

const { EventEmitter } = require('events');
const WebSocket = require('ws');

const RTM_PING_MS = 5_000;
const AMOJO_PING_MS = 20_000;

class Realtime extends EventEmitter {
  /** @param {import('./client').KommoClient} client */
  constructor(client) {
    super();
    this.c = client;
    this.stopped = false;
    this.rtm = null;
    this.jo = null;
    this.uid = 0;
    this.seenTalk = new Set();     // talkId:last_message_at_msec
    this.seenMsg = new Set();      // ids de mensaje ya emitidos
    this.backoff = { rtm: 1000, jo: 1000 };
  }

  async start() {
    this.stopped = false;
    await Promise.all([this._openRtm(), this._openAmojo()]);
  }

  stop() {
    this.stopped = true;
    for (const ws of [this.rtm, this.jo]) { try { ws && ws.close(); } catch { /* ya cerrado */ } }
  }

  _remember(set, key, max = 5000) {
    if (set.has(key)) return false;
    set.add(key);
    if (set.size > max) { const keep = [...set].slice(-Math.floor(max / 4)); set.clear(); keep.forEach((k) => set.add(k)); }
    return true;
  }

  _retry(which, fn) {
    if (this.stopped) return;
    const wait = this.backoff[which];
    this.backoff[which] = Math.min(wait * 2, 60_000);
    this.emit('status', { socket: which, state: 'reconnecting', inMs: wait });
    setTimeout(() => fn.call(this).catch((e) => { this.emit('error', e); this._retry(which, fn); }), wait);
  }

  // ---------- ws.kommo.com (CRM) ----------

  async _openRtm() {
    const cookie = await this.c.cookieHeader();
    return new Promise((resolve) => {
      const { subdomain, userAgent, base, account } = this.c;
      const ws = new WebSocket(`wss://ws.kommo.com/${subdomain}/v2/rtm`, { headers: { Cookie: cookie, Origin: base, 'User-Agent': userAgent } });
      this.rtm = ws;
      let ping = null;
      const send = (method, params) => ws.readyState === 1 && ws.send(JSON.stringify([{ uid: String(++this.uid), method, ...(params ? { params } : {}) }]));
      ws.on('open', () => {
        this.backoff.rtm = 1000;
        send('subscribe', { channel: `inbox:talks:${account.id}` });
        ping = setInterval(() => send('activity'), RTM_PING_MS);
        this.emit('status', { socket: 'rtm', state: 'open' });
        resolve();
      });
      ws.on('message', (buf) => {
        for (const line of String(buf).split('\n')) {
          if (!line.trim()) continue;
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          this._onRtm(msg);
        }
      });
      ws.on('error', (e) => this.emit('error', e));
      ws.on('close', () => { clearInterval(ping); resolve(); this._retry('rtm', this._openRtm); });
    });
  }

  _onRtm(msg) {
    const body = msg && msg.method === 'message' && msg.body;
    if (!body || !String(body.channel || '').startsWith('inbox:talks:')) return;
    const m = body.payload && body.payload.model;
    if (!m) return;
    const last = m.last_message || {};
    const talk = {
      talkId: m.id, chatId: m.chat_id, contactId: m.contact_id, contactName: m.contact && m.contact.name,
      entity: m.entity ? { type: m.entity.type, id: m.entity.id } : null, source: m.chat_source,
      isRead: m.is_read, lastMessage: { text: last.text, fromClient: last.id == null, at: Math.round((last.last_message_at_msec || last.last_message_at || 0) * 1000) },
    };
    if (!this._remember(this.seenTalk, `${m.id}:${last.last_message_at_msec || last.last_message_at}`)) return;
    this.emit('talk', talk);
    // last_message.id === null → lo escribió el cliente: buscar el/los mensajes completos.
    if (talk.lastMessage.fromClient && m.chat_id) this._fetchIncoming(talk).catch((e) => this.emit('error', e));
  }

  async _fetchIncoming(talk) {
    const list = await this.c.messages(talk.chatId, { limit: 10 });
    const fresh = list.filter((x) => x.direction === 'in' && this._remember(this.seenMsg, x.id)).reverse();
    for (const x of fresh) this.emit('message', { ...x, talkId: x.talkId || talk.talkId, contactId: talk.contactId, entity: talk.entity, source: talk.source });
  }

  // ---------- wsjo.kommo.com (amojo) ----------

  async _openAmojo() {
    const token = await this.c.token();
    const r = await fetch(`https://wsjo.kommo.com/rtm.start/${this.c.account.amojoId}?stand=v16`, {
      method: 'POST', headers: { 'X-Auth-Token': token, Origin: this.c.base, 'User-Agent': this.c.userAgent },
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok || !j.url) throw new Error(`rtm.start falló (HTTP ${r.status})`);
    return new Promise((resolve) => {
      const ws = new WebSocket(j.url, { headers: { Origin: this.c.base, 'User-Agent': this.c.userAgent } });
      this.jo = ws;
      let ping = null;
      ws.on('open', () => {
        this.backoff.jo = 1000;
        ws.send(JSON.stringify({ action: 'SET_LANG', data: { lang: 'es' } }));
        ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), AMOJO_PING_MS);
        this.emit('status', { socket: 'amojo', state: 'open' });
        resolve();
      });
      ws.on('message', (buf) => {
        const s = String(buf);
        if (s === 'pong') return;
        let msg; try { msg = JSON.parse(s); } catch { return; }
        this._onAmojo(msg);
      });
      ws.on('error', (e) => this.emit('error', e));
      ws.on('close', () => { clearInterval(ping); resolve(); this._retry('jo', this._openAmojo); });
    });
  }

  _onAmojo(msg) {
    const { normalizeMessage } = require('./client');
    const d = msg.data || {};
    switch (msg.type) {
      case 'typing':
        this.emit('typing', {
          chatId: d.chat_id, talkId: d.dialog_id, expiresAt: d.expired_at,
          user: d.user ? { id: d.user.id, name: d.user.full_name || d.user.name, origin: d.user.origin, bot: !!d.user.bot } : { id: d.user_id },
        });
        break;
      case 'message_created': {
        if (!d.message) break;
        const m = normalizeMessage(d.message);
        if (!this._remember(this.seenMsg, m.id)) break;
        this.emit(m.direction === 'in' ? 'message' : 'sent', m);
        break;
      }
      case 'message_delivery_status_changed':
        this.emit('delivery', { id: d.id, chatId: d.chat_id, status: d.delivery_status, errorCode: d.error_code, error: d.error && d.error.description || d.last_error || null });
        break;
      default:
        break;
    }
  }
}

module.exports = { Realtime };
