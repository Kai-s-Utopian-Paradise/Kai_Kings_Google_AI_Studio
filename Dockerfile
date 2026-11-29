# Production image for Cloud Run.
# The inline Cloud Build trigger runs: docker build . -f Dockerfile
# GEMINI_API_KEY is read at request time from the environment. Do not bake it in.

FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server.ts ./server.ts
COPY --from=build /app/server ./server

EXPOSE 8080

CMD ["npm", "start"]
