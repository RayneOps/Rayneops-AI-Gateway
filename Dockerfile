FROM node:24-bookworm-slim AS build
WORKDIR /gateway
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src src
RUN npm run build && npm prune --omit=dev --offline --no-audit

FROM node:24-bookworm-slim
WORKDIR /gateway
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY --from=build /gateway/node_modules node_modules
COPY --from=build /gateway/dist dist
COPY src/db/migrations dist/db/migrations
COPY src/admin src/admin
COPY package.json .
USER node
EXPOSE 3000
HEALTHCHECK --interval=20s --timeout=5s --start-period=15s CMD ["node","-e","fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","dist/server.js"]
