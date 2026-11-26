# Official Node.js 22 image, pinned to an exact build. No npm install: the app has no dependencies.
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
WORKDIR /app
# Files stay owned by root: the app (user 1000) can read its code but not change it.
COPY . /app
USER 1000:1000
CMD ["node", "server.js"]
