FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY lib lib
COPY *.js ./
USER node
# The command picks the role: shop-api, payments-api or loadgen (see docker-compose.yml).
CMD ["node", "-r", "./lib/telemetry.js", "shop-api.js"]
