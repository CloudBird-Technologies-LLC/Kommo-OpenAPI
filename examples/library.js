'use strict';

// Ejemplo: usar KommoClient directamente, con la cookie de una sesión que ya gestionas tú.
//   KOMMO_SUBDOMAIN=micuenta KOMMO_COOKIE="..." node examples/library.js

const { KommoClient } = require('../src');

(async () => {
  const kommo = new KommoClient({ subdomain: process.env.KOMMO_SUBDOMAIN, cookie: process.env.KOMMO_COOKIE });
  await kommo.connect();
  console.log('Conectado a', kommo.account.name);

  kommo.on('message', (m) => console.log(`← ${m.from.name}: ${m.text}`));
  kommo.on('typing', (t) => console.log(`… ${t.user.name} está escribiendo`));
  kommo.on('delivery', (d) => console.log(`✓ entregado ${d.id} (estado ${d.status})`));
})();
