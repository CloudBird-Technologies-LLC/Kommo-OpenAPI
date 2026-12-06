# Kommo OpenAPI — imagen con Node.js y Chromium (Playwright) listos para las instancias.
# La versión de la imagen debe coincidir con la de "playwright" en package.json.
FROM mcr.microsoft.com/playwright:v1.65.2-noble

ENV NODE_ENV=production \
    PORT=3790 \
    DATA_DIR=/app/data/instances \
    HEADLESS=true \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY docs ./docs
COPY README.md LICENSE ./

# Datos persistentes (perfiles de navegador = sesiones de Kommo, claves y webhooks de cada instancia)
RUN mkdir -p /app/data/instances && chown -R pwuser:pwuser /app/data
VOLUME ["/app/data"]

USER pwuser
EXPOSE 3790

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3790)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
