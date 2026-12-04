# Unifiedtree Documents - production image.
# Includes LibreOffice so Word / PowerPoint / Excel files are previewed in the browser.
#
#   docker build -t unifiedtree-documents .
#   docker run -d -p 4000:4000 -v ut-data:/data --env-file .env unifiedtree-documents
FROM node:24-slim

# LibreOffice (headless) + common fonts so converted documents look right.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-writer libreoffice-impress libreoffice-calc \
      fonts-dejavu fonts-liberation fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=4000 \
    DATA_DIR=/data \
    SOFFICE_PATH=/usr/bin/soffice

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Database, uploads and backups live on a volume; the app runs as a non-root user.
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# SIGTERM lets the server finish requests, checkpoint and close the database (see server.js).
STOPSIGNAL SIGTERM
CMD ["node", "src/server.js"]
