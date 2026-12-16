FROM node:22-bookworm-slim

# yt-dlp runs as a standalone binary; python3 + certs help with some extractors.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates python3 curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Skip youtube-dl-exec's GitHub API download (rate-limited on shared build IPs).
# We fetch the release binary directly below instead.
ENV YOUTUBE_DL_SKIP_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

RUN mkdir -p node_modules/youtube-dl-exec/bin \
  && curl -fsSL --retry 3 --retry-delay 2 \
      -o node_modules/youtube-dl-exec/bin/yt-dlp \
      https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
  && chmod +x node_modules/youtube-dl-exec/bin/yt-dlp \
  && node_modules/youtube-dl-exec/bin/yt-dlp --version

COPY . .

ENV PORT=10000
ENV HOST=0.0.0.0
EXPOSE 10000

CMD ["node", "server.js"]
