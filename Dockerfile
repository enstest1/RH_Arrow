FROM node:22-alpine
WORKDIR /app
COPY ink/monitor.js ./ink/monitor.js
RUN npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund ws@8
ENV NODE_ENV=production
CMD ["node","ink/monitor.js"]
