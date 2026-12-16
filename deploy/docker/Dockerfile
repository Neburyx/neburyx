FROM node:24.22.2-bookworm-slim AS builder
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
# The release the web app names in its documentation links: the release script sets it, and a build from source leaves it empty, so the links name main.
ARG NEBURYX_VERSION=""
RUN pnpm build
RUN pnpm --filter @neburyx/api deploy --prod /out/api
RUN pnpm --filter @neburyx/ee-ask deploy --prod /out/ee-ask
RUN pnpm --filter @neburyx/ee-evidence deploy --prod /out/ee-evidence
RUN pnpm --filter @neburyx/ee-auth deploy --prod /out/ee-auth
RUN pnpm --filter @neburyx/ee-policy deploy --prod /out/ee-policy
RUN pnpm --filter @neburyx/ee-audit deploy --prod /out/ee-audit

FROM node:24.22.2-bookworm-slim
ENV NODE_ENV=production \
    NEBURYX_HOST=0.0.0.0 \
    NEBURYX_CONTAINER=true \
    NEBURYX_WEB_ROOT=/app/web
WORKDIR /app
COPY --from=builder /out/api/package.json ./package.json
COPY --from=builder /out/api/node_modules ./node_modules
COPY --from=builder /out/api/dist ./dist
COPY --from=builder /out/api/migrations ./migrations
COPY --from=builder /repo/apps/web/dist ./web
COPY --from=builder /out/ee-ask/package.json ./ee/ask/package.json
COPY --from=builder /out/ee-ask/node_modules ./ee/ask/node_modules
COPY --from=builder /out/ee-ask/dist ./ee/ask/dist
COPY --from=builder /out/ee-ask/prompts ./ee/ask/prompts
COPY --from=builder /out/ee-evidence/package.json ./ee/evidence/package.json
COPY --from=builder /out/ee-evidence/node_modules ./ee/evidence/node_modules
COPY --from=builder /out/ee-evidence/dist ./ee/evidence/dist
COPY --from=builder /out/ee-auth/package.json ./ee/auth/package.json
COPY --from=builder /out/ee-auth/node_modules ./ee/auth/node_modules
COPY --from=builder /out/ee-auth/dist ./ee/auth/dist
COPY --from=builder /out/ee-auth/data ./ee/auth/data
COPY --from=builder /out/ee-policy/package.json ./ee/policy/package.json
COPY --from=builder /out/ee-policy/node_modules ./ee/policy/node_modules
COPY --from=builder /out/ee-policy/dist ./ee/policy/dist
COPY --from=builder /out/ee-audit/package.json ./ee/audit/package.json
COPY --from=builder /out/ee-audit/node_modules ./ee/audit/node_modules
COPY --from=builder /out/ee-audit/dist ./ee/audit/dist
COPY --from=builder /repo/ee/migrations ./ee/migrations
COPY --from=builder /repo/ee/LICENSE ./ee/LICENSE
COPY --from=builder /repo/deploy/docker/entrypoint.mjs ./entrypoint.mjs
COPY --from=builder /repo/LICENSE /repo/NOTICE /repo/THIRD-PARTY-NOTICES.md ./legal/
RUN mkdir -p /data/exports && chown -R node:node /data && chmod 700 /data/exports
USER node
EXPOSE 8080
ENTRYPOINT ["node", "entrypoint.mjs"]
CMD ["api"]
