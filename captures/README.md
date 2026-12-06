# Capturas

Aquí se guardan capturas de tráfico **crudas** de la web de Kommo (WebSockets, peticiones, flujo de acceso), útiles para documentar el protocolo.

**Nunca se suben a git**: contienen identificadores reales de cuentas, chats, contactos, teléfonos y, a veces, tokens. Solo se versiona este archivo.

- `*.raw.json`: tráfico completo capturado desde un navegador.
- `login-*.json`: flujo de inicio de sesión de una instancia (`CAPTURE_AUTH=true`). Ya viene sin contraseñas, tokens ni valores de cookies, pero sigue siendo información de tu cuenta.

Para documentar algo nuevo en `docs/protocol.md`, copia solo la **forma** de los datos y sustituye todos los valores reales por marcadores (`{chat_id}`) o ejemplos (`3000001`, `Cliente`).
