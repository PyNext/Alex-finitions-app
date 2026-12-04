FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-fra tesseract-ocr-nld tesseract-ocr-eng libheif-examples imagemagick \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
# PDF.js runs in the browser; its optional native Node canvas is not needed.
RUN npm ci --omit=dev --omit=optional

COPY src ./src
COPY views ./views
COPY public ./public

ENV NODE_ENV=production
ENV PORT=4789
ENV HOST=0.0.0.0
ENV DATA_DIR=/data

EXPOSE 4789 8443
VOLUME ["/data"]

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
