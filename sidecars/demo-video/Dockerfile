# Render service image: Chromium (from the matching Playwright image), ffmpeg
# and the pinned voice models baked in, so a running container needs no
# downloads and no write access outside its data volume.
FROM mcr.microsoft.com/playwright:v1.64.1-noble

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY bin ./bin
COPY src ./src

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DEMO_VIDEO_TTS_DIR=/opt/demo-video/tts \
    DEMO_VIDEO_DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8080
# Models are fetched once at build and checked against their SHA-256 pins.
RUN node -e "import('./src/engine/voice.mjs').then((v) => v.ensureTtsModels())" \
 && chmod -R a-w /opt/demo-video \
 && mkdir -p /data && chown pwuser:pwuser /data

USER pwuser
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "bin/server.mjs"]
