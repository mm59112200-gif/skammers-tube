FROM node:22-bookworm-slim

# yt-dlp bundles its own binary; python3 + certs help with some extractors.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates python3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV PORT=10000
ENV HOST=0.0.0.0
EXPOSE 10000

CMD ["node", "server.js"]
