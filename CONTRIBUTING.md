# Contribuir a Kommo OpenAPI

¡Gracias por ayudar! El objetivo es documentar y envolver el protocolo de chats de Kommo en una API abierta y estable.

## Cómo capturar una parte nueva del protocolo

1. Arranca el servidor con `CAPTURE_AUTH=true` si vas a estudiar el inicio de sesión, o captura el tráfico desde las DevTools de tu navegador (pestañas *Red* → *WS*).
2. Guarda las capturas crudas en `captures/`. Git ignora esa carpeta: **nunca** subas tráfico real.
3. Documenta en `docs/protocol.md` solo la **forma** de las peticiones y eventos:
   - IDs de cuenta, chat, contacto, lead o usuario → marcadores como `{chat_id}` o números de ejemplo (`3000001`).
   - Nombres, teléfonos, correos y textos de mensajes → valores inventados (`Cliente`, `+52XXXXXXXXXX`, `u***@dominio.com`).
   - Tokens, cookies, `csrf_token` y reCAPTCHA → `…` o `[redactado]`.
4. Antes de abrir un PR, ejecuta:

   ```bash
   npm run check:secrets
   ```

   Busca JWT, cookies de sesión, cabeceras `X-Auth-Token`, correos, teléfonos y UUID reales en todo lo que entraría en git.

## Estilo

- Node ≥ 20.12, CommonJS, sin dependencias innecesarias (hoy solo `ws` y `playwright`).
- Comentarios y mensajes de error en español.
- Cada endpoint nuevo va en `src/client.js` (lógica), en `src/server.js` (ruta HTTP) y en la tabla de la API del README.

## Ideas pendientes

Lo que falta por capturar está al final de [docs/protocol.md](docs/protocol.md#pendiente-de-capturar): adjuntos, estados de leído o error, mensajes con plantilla…
