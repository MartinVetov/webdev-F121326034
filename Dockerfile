# Study Groups: Node 22, no build step. Migrations run when the server starts (npm start).
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Dependencies first, so this layer is reused when only the code changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY migrations ./migrations
COPY public ./public
COPY src ./src
COPY mcp-server ./mcp-server

# Do not run as root.
USER node

# The host sets PORT (Render does); 3000 is the fallback.
EXPOSE 3000
CMD ["node", "src/server.js"]
