# Builds the browser app (Next.js) and puts it inside Caddy, the front door.
# Build context is the repository root.
FROM node:22-bookworm AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY packages/core packages/core
COPY apps/web apps/web
# Icons and the install manifest are shared with the original web app.
COPY web/icons web/icons
COPY web/manifest.json web/manifest.json
# The app's version number lives here.
COPY apps/mobile/app.json apps/mobile/app.json
RUN npm run build -w apps/web

FROM caddy:2
COPY --from=build /src/apps/web/out /srv/web
