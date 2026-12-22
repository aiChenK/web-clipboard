FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN node -p "JSON.stringify({node:process.version,sqlite:process.versions.sqlite})" \
  && npm ci --omit=dev --engine-strict

COPY server.js ./
COPY src/ ./src/
COPY public/ ./public/

EXPOSE 3000

ENV PORT=3000
ENV EXPIRE_HOURS=168

# 单用户模式（默认）
# ENV ACCESS_PASSWORD=yourpassword

# 多用户模式
# ENV ACCESS_PASSWORDS=user1:pass1,user2:pass2,user3:pass3
# ENV MIGRATE_DEFAULT_USER=user1

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health', {redirect:'error'}).then(async r => process.exit(r.status === 200 && (await r.json()).status === 'ok' ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
