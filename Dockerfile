FROM mcr.microsoft.com/playwright:v1.50.0-noble

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY src ./src
COPY public ./public

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=5175 \
    DATA_DIR=/app/data \
    TZ=Asia/Shanghai

VOLUME ["/app/data"]
EXPOSE 5175

CMD ["node", "src/start.js"]
