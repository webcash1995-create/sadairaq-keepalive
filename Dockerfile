
FROM node:22-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=0
ENV PORT=3000

COPY package*.json ./

RUN npm install --omit=dev --ignore-scripts
RUN npx playwright install --with-deps chromium

COPY . .

USER node

EXPOSE 3000

CMD ["node", "server.js"]
