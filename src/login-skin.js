'use strict';

// "Piel" para las pantallas de acceso de Kommo dentro del navegador de una instancia.
//
// Se usa el formulario REAL de Kommo (CSRF, reCAPTCHA, 2FA, selección de cuenta y recuperación de
// contraseña siguen funcionando), pero se oculta todo lo demás: menú, ilustraciones, avisos de cookies,
// chat de soporte… El script marca con [data-kop-focus] el bloque activo y expone window.__kopFocus(),
// que devuelve su rectángulo; la página de acceso remoto recorta la transmisión a ese rectángulo, así que
// el usuario solo ve los campos y botones.
//
// Si no hay un bloque conocido (p. ej. el acceso con Google, o un desafío de reCAPTCHA en pantalla),
// no se oculta nada y __kopFocus() devuelve null: la vista remota muestra la página completa.

const SKIN_SCRIPT = `(() => {
  if (window.top !== window || !/(^|\\.)kommo\\.com$/i.test(location.hostname)) return;

  const CSS = \`
    html[data-kop-skin], html[data-kop-skin] body { background: #fff !important; }
    html[data-kop-skin] body *:not([data-kop-focus]):not([data-kop-focus] *) { visibility: hidden !important; pointer-events: none !important; }
    html[data-kop-skin] [data-kop-focus] { visibility: visible !important; pointer-events: auto !important; }
    html[data-kop-skin] [data-kop-focus] picture { display: none !important; }
  \`;

  const shown = (el) => !!el && !el.closest('.hidden') && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
  const first = (sel, root = document) => [...root.querySelectorAll(sel)].find(shown) || null;

  // Desafío de reCAPTCHA visible: Google lo coloca en top:-10000px mientras está oculto.
  const challenge = () => [...document.querySelectorAll('iframe[src*="recaptcha"][src*="bframe"]')].some((f) => {
    const r = f.getBoundingClientRect();
    return r.width > 50 && r.height > 50 && r.bottom > 0 && r.top < innerHeight;
  });

  // Sube desde un elemento interior mientras el contenedor siga siendo "estrecho" (una tarjeta, no la página).
  const compact = (root, inner, max = 640) => {
    let node = inner;
    if (!node) return root;
    while (node.parentElement && node.parentElement !== root && node.parentElement.getBoundingClientRect().width <= max) node = node.parentElement;
    return node;
  };

  function pick() {
    if (challenge()) return null;
    const accounts = first('.js-external-user-accounts');
    if (accounts) return compact(accounts, first('.js-account-list-heading', accounts), 760);
    // Pasos en ventana (recuperar contraseña, 2FA…): cubren el formulario, se enfoca su contenido.
    const modal = first('.login-modal-container');
    if (modal) return compact(modal, first('form', modal) || modal.firstElementChild);
    for (const block of document.querySelectorAll('[class*="js-external-"]')) {
      if (!shown(block)) continue;
      return first('[class~="max-w-448"], [class~="md:w-448"]', block) || compact(block, first('form', block));
    }
    return first('#page_auth_holder');   // login de una cuenta (subdominio.kommo.com)
  }

  let current = null;
  function apply() {
    const el = pick();
    if (el !== current) {
      if (current) current.removeAttribute('data-kop-focus');
      if (el) el.setAttribute('data-kop-focus', '');
      current = el;
    }
    document.documentElement.toggleAttribute('data-kop-skin', !!el);
    return el;
  }

  let active = false;
  window.__kopFocus = () => {
    const el = active ? apply() : null;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const pad = 20;
    const x = Math.max(0, Math.floor(r.left - pad)), y = Math.max(0, Math.floor(r.top - pad));
    const w = Math.min(innerWidth, Math.ceil(r.right + pad)) - x, h = Math.min(innerHeight, Math.ceil(r.bottom + pad)) - y;
    return w > 80 && h > 80 ? { x, y, w, h } : null;
  };

  const start = () => {
    // Solo en pantallas de acceso: dentro del CRM (miles de nodos) no se hace nada.
    if (!document.querySelector('[class*="js-external-sign-in"], .js-external-user-accounts, #page_auth_holder')) return;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    active = true;
    apply();
    new MutationObserver(() => apply()).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();`;

module.exports = { SKIN_SCRIPT };
