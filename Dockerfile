# One small image: Bun runtime + git + supervisor + seed app.
FROM oven/bun:1.2-alpine

RUN apk add --no-cache git \
 && git config --system --add safe.directory '*'

WORKDIR /opt/self-aware

# Dependencies first for layer caching.
COPY package.json bun.lock* ./
RUN bun install --production
COPY app/package.json app/bun.lock* app/
RUN cd app && bun install --production

COPY . .

ENV NODE_ENV=production \
    SEED_DIR=/opt/self-aware/app \
    WORKSPACE_DIR=/workspace \
    CANDIDATE_DIR=/tmp/candidate \
    DATA_DIR=/data

RUN mkdir -p /workspace /data && chown -R bun:bun /workspace /data
USER bun

VOLUME ["/workspace", "/data"]
EXPOSE 3000 7000
CMD ["bun", "run", "supervisor/main.ts"]
