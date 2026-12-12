# The Little Oven example as one container: the page and the API on one port (PORT, default 8080).
# Build it from the repository root, because the example uses the workspace's packages:
#   docker build -f examples/shop/Dockerfile -t teovo-shop .
#   docker run -p 8080:8080 -e GEMINI_API_KEY=… -e TEOVO_DATABASE_URL=… -e TEOVO_KEY_SECRET=… -e DEMO_TRUST_PROXY=1 teovo-shop
FROM node:22-slim
WORKDIR /app

# Every workspace's package.json first, so `npm ci` is cached until a dependency changes.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/server/package.json packages/server/
COPY packages/react/package.json packages/react/
COPY packages/db/package.json packages/db/
COPY packages/cli/package.json packages/cli/
COPY packages/cloud/package.json packages/cloud/
COPY examples/shop/package.json examples/shop/
COPY examples/workers-ai-check/package.json examples/workers-ai-check/
RUN npm ci

COPY packages packages
COPY examples/shop examples/shop
# The packages (tsc), then the page (vite build → examples/shop/dist).
RUN npm run build && npm run build -w teovo-example-shop

# Hosted for anyone to try: a shop per visitor, low limits, no uploads. The server refuses to start without
# TEOVO_KEY_SECRET (see the README's "Host it").
ENV NODE_ENV=production DEMO_PUBLIC=1 PORT=8080
EXPOSE 8080
USER node
CMD ["node", "--import", "tsx", "examples/shop/server.ts"]
