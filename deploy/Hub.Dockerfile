FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates poppler-utils unzip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/astra-qa
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev
COPY apps/hub/ apps/hub/
COPY engine/ engine/
COPY knowledge/ knowledge/
COPY adapters/ adapters/
COPY workers/browser/client.mjs workers/browser/policy.mjs workers/browser/
RUN mkdir /data && chown node:node /data
ENV ASTRA_DATA_DIR=/data ASTRA_HUB_HOST=0.0.0.0 ASTRA_HUB_PORT=3080
USER node
CMD ["node", "apps/hub/start.mjs"]
