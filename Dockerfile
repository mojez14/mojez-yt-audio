FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip curl ca-certificates unzip \
 && rm -rf /var/lib/apt/lists/*

# deno: JS runtime yt-dlp needs for YouTube player challenges
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh -s -- -y

RUN pip3 install --break-system-packages yt-dlp bgutil-ytdlp-pot-provider

WORKDIR /opt/potsrv
COPY potsrv/package.json potsrv/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY potsrv/build ./build

WORKDIR /opt/app
COPY app.js .

ENV POT_DIR=/opt/potsrv
EXPOSE 7860
CMD ["node", "app.js"]
