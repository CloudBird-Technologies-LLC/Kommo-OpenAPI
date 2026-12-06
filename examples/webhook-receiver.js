'use strict';

// Ejemplo: recibe los eventos de Kommo OpenAPI por webhook y responde automáticamente.
//   1. En el .env del servidor: WEBHOOK_URL=http://localhost:4000/kommo
//   2. node examples/webhook-receiver.js   (con API_URL, API_KEY e INSTANCE en el entorno)

const http = require('http');

const API_URL = process.env.API_URL || 'http://localhost:3790';
const API_KEY = process.env.API_KEY;
const INSTANCE = process.env.INSTANCE || 'ventas';

async function reply(talkId, text) {
  const r = await fetch(`${API_URL}/instances/${INSTANCE}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ talk_id: talkId, text }),
  });
  return r.json();
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    res.end('ok');
    let ev; try { ev = JSON.parse(raw); } catch { return; }
    if (ev.event !== 'message') return;
    const m = ev.data;
    console.log(`[${ev.instance}] ${m.from.name}: ${m.text}`);
    if (/^hola\b/i.test(m.text || '')) await reply(m.talkId, `¡Hola, ${m.from.name}! En un momento te atendemos.`);
  });
}).listen(4000, () => console.log('Webhook en http://localhost:4000/kommo'));
