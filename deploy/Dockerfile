FROM node:24-alpine
WORKDIR /app
COPY apps/signaling/package*.json ./apps/signaling/
RUN npm ci --prefix apps/signaling --omit=dev --ignore-scripts
COPY apps/signaling/*.cjs ./apps/signaling/
COPY packages/protocol/wire.cjs ./packages/protocol/
USER node
EXPOSE 8787
CMD ["node","apps/signaling/start.cjs"]
