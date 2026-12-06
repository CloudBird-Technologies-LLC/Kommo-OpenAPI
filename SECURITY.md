# Seguridad

## Qué es sensible

| Dato | Dónde vive | Equivale a |
|---|---|---|
| `data/instances/<nombre>/browser/` | Perfil del navegador de cada instancia | Tu sesión iniciada en Kommo |
| `.env` → `API_KEY` | Variables del servidor | Acceso completo a la API (enviar mensajes en tu nombre) |
| `data/instances/<nombre>/config.json` | Clave de la instancia (`kop_…`) y secreto del webhook | Acceso a esa instancia |
| `data/instances/<nombre>/cookies.json` | Cookies de Kommo guardadas para sobrevivir a reinicios | Tu sesión iniciada en Kommo |
| Enlace de `/login/<token>` | Respuesta de `POST /instances/:name/login` | Control del navegador de la instancia durante 15 min |
| `captures/` | Capturas de tráfico | Datos reales de tu cuenta y tus clientes |

`data/`, `.env` y `captures/` están en `.gitignore`. No los compartas.

## Recomendaciones para producción

- Sirve el servidor **solo por HTTPS** (`PUBLIC_URL=https://…`), detrás de un proxy inverso. La página de acceso transmite lo que escribes, incluida la contraseña de Kommo.
- Usa una `API_KEY` larga y aleatoria, por ejemplo `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- No expongas el puerto a Internet sin proxy ni firewall.
- Lo ideal es usar un **usuario de Kommo dedicado** a la integración, con 2FA y solo los permisos que necesite.
- El servidor **no guarda contraseñas**: el inicio de sesión ocurre en el navegador de la instancia, como en cualquier navegador.

## Reportar una vulnerabilidad

Abre un aviso privado en la pestaña *Security* del repositorio (GitHub Security Advisories) en lugar de un issue público.
