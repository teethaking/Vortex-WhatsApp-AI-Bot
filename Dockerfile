FROM node:20-slim

# ffmpeg + yt-dlp for .play/.dl/.xv (bootstrap also fetches standalone builds on panels without them)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg yt-dlp ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

# vendor/ holds the patched libsignal that package.json installs from, so it must exist before npm install
COPY package*.json ./
COPY vendor ./vendor
# npm ci installs exactly what package-lock.json pins, so CI, Docker and Railway all run the same tree
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . .

# Persistence: mount these at runtime (Docker: -v $PWD/session:/app/session -v $PWD/data:/app/data)
# or set DATABASE_URL (Railway/Postgres) so the login and settings survive redeploys.
# NOTE: no VOLUME instruction here — Railway rejects it and the deploy fails.

EXPOSE 3000
CMD ["node", "index.js"]
