FROM node:22-alpine
WORKDIR /app
COPY ink/monitor.js ink/subblocks.js ink/metrics.js ink/telemetry.js ink/geo-probe.js ./ink/
RUN npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund ws@8 pg@8
ENV NODE_ENV=production
CMD ["node","ink/monitor.js"]
