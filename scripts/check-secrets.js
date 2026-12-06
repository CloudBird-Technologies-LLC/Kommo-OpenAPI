'use strict';

// Revisa los archivos que entrarían en git en busca de datos sensibles antes de publicar:
// cookies, tokens, JWT, correos, teléfonos y UUID reales. Uso: npm run check:secrets
// Para permitir un valor concreto (p. ej. un ejemplo), añádelo a ALLOW.

const { execSync } = require('child_process');
const fs = require('fs');

const ALLOW = [/u\*\*\*@dominio\.com/, /noreply@/, /support@kommo\.com/, /11111111-2222-4333-8444-555555555555/, /xxxxxxxx-xxxx/];
const RULES = [
  ['JWT', /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['Cookie de sesión', /\b(session_id|access_token|refresh_token|csrf_token)=[^;\s"'`]{8,}/g],
  ['Cabecera de token', /X-Auth-Token:\s*[0-9a-f-]{20,}/gi],
  ['Correo', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ['Teléfono', /\+\d{10,14}\b/g],
  ['UUID', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
];
const SKIP = /(^|\/)(package-lock\.json|LICENSE)$|\.(webp|png|jpe?g|gif|ico)$/;

const files = execSync('git ls-files --cached --others --exclude-standard', { encoding: 'utf8' }).split('\n').filter((f) => f && !SKIP.test(f));
let found = 0;
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const [name, re] of RULES) {
      for (const m of line.matchAll(re)) {
        if (ALLOW.some((a) => a.test(m[0]))) continue;
        found++;
        console.log(`${f}:${i + 1}  ${name}: ${m[0].slice(0, 12)}…`);
      }
    }
  });
}
if (found) { console.error(`\n${found} posible(s) dato(s) sensible(s). Revísalos antes de publicar.`); process.exit(1); }
console.log(`OK: ${files.length} archivos revisados, sin datos sensibles.`);
