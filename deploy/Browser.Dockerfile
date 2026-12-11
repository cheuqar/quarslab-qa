FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/astra-qa/workers/browser
COPY workers/browser/package.json workers/browser/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev
COPY workers/browser/*.mjs ./
ENV HOME=/tmp/astra-worker-home
USER pwuser
ENTRYPOINT ["node", "server.mjs"]
