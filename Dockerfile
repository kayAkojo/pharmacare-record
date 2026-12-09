FROM node:24-slim
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY templates ./templates
COPY public ./public
# Hosted: HTTPS is provided by the host, so the sign-in cookie is HTTPS-only. One copy only (SQLite).
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/data BACKUP_DIR=/backups COOKIE_SECURE=1 TZ=Africa/Accra
VOLUME ["/data", "/backups"]
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
EXPOSE 3000
CMD ["node", "server.js"]
