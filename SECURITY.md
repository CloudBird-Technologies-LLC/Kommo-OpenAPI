# Seguridad

## Qué es sensible

| Dato | Dónde vive | Equivale a |
|---|---|---|
| `data/instances/<nombre>/browser/` | Perfil del navegador de cada instancia | Tu sesión iniciada en Kommo |
| `data/admin.json` | Usuario admin, contraseña (hash scrypt) y API key global `kog_…` | Acceso completo al panel y a la API |
| `.env` → `API_KEY` (opcional) | Variables del servidor | Acceso completo a la API (enviar mensajes en tu nombre) |
| Código de instalación | Logs del primer arranque (o `SETUP_TOKEN`) | Poder crear el administrador mientras el servidor no esté configurado |
| `data/instances/<nombre>/config.json` | Clave de la instancia (`kop_…`) y secreto del webhook | Acceso a esa instancia |
| `data/instances/<nombre>/cookies.json` | Cookies de Kommo guardadas para sobrevivir a reinicios | Tu sesión iniciada en Kommo |
| Enlace de `/login/<token>` | Respuesta de `POST /instances/:name/login` | Control del navegador de la instancia durante 15 min |
| `captures/` | Capturas de tráfico | Datos reales de tu cuenta y tus clientes |

`data/`, `.env` y `captures/` están en `.gitignore`. No los compartas.

## Recomendaciones para producción

- Sirve el servidor **solo por HTTPS** (`PUBLIC_URL=https://…`), detrás de un proxy inverso. La página de acceso transmite lo que escribes, incluida la contraseña de Kommo.
- Completa la **configuración inicial** justo después de desplegar: hasta entonces, quien vea los logs puede crear el administrador. Usa una contraseña de administrador larga.
- Si defines `API_KEY`, que sea larga y aleatoria, por ejemplo `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- No expongas el puerto a Internet sin proxy ni firewall.
- Lo ideal es usar un **usuario de Kommo dedicado** a la integración, con 2FA y solo los permisos que necesite.
- El panel limita los intentos de acceso (8 cada 15 min por IP), usa cookie HttpOnly + SameSite=Strict y exige la cabecera `X-KOP-Panel` en peticiones que modifican datos.
- El servidor **no guarda contraseñas de Kommo**: el inicio de sesión ocurre en el navegador de la instancia, como en cualquier navegador.

## Reportar una vulnerabilidad

Abre un aviso privado en la pestaña *Security* del repositorio (GitHub Security Advisories) en lugar de un issue público.
