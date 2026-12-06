FROM node:22-alpine

RUN apk add --no-cache tzdata

WORKDIR /app

ENV NODE_ENV=production \
    PORT=7000 \
    TZ=Europe/Budapest

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY . .

USER node

EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||7000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
