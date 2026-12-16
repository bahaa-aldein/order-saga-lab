FROM node:24-slim

# Prisma's migration engine needs OpenSSL.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Generating the client needs DATABASE_URL to be set, but never connects to it.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npm run db:generate \
    && npm run build

USER node
CMD ["node", "dist/workers/inventory-worker.js"]
