# Build the web app.
FROM node:26-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY client client
RUN npm run build -w client

# Run the server, which also serves the built web app.
FROM node:26-slim
ENV NODE_ENV=production IN_CONTAINER=1 STATIC_DIR=/app/client/dist PORT=4000
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace server && npm cache clean --force
COPY server/tsconfig.json server/
COPY server/src server/src
COPY server/scripts/demo.ts server/scripts/
COPY --from=web /app/client/dist client/dist
USER node
WORKDIR /app/server
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Apply pending database migrations, then start. exec lets the server receive stop signals.
CMD ["sh", "-c", "node --import tsx src/db/setup.ts && exec node --import tsx src/index.ts"]
