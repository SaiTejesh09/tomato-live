FROM node:22-bookworm-slim AS build
WORKDIR /service
COPY package*.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit
COPY src ./src
COPY frontend ./frontend
COPY build.mjs ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /service
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force
COPY --from=build /service/dist ./dist
COPY db ./db
USER node
EXPOSE 3000
CMD ["node","dist/src/main.js"]
