FROM mcr.microsoft.com/devcontainers/typescript-node:20-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg \
        postgresql-client \
        redis-tools \
        python3-pip \
        curl \
        ca-certificates \
        jq \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
        -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp

RUN npm install -g supabase
