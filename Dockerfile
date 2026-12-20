FROM node:22-alpine
WORKDIR /app
COPY ink/monitor.js ink/subblocks.js ink/metrics.js ink/telemetry.js ink/reconcile.js ink/live-reconciliation.js ink/geo-probe.js ink/nft-scanner.js ink/shadow-trigger.js ink/wallet-vault.js ink/nonce-budget.sql ink/reserve-execution.js ink/execution-policy.js ink/prepare-execution.js ./ink/
RUN npm init -y >/dev/null && npm pkg set type=module && npm install --omit=dev --no-audit --no-fund ws@8 pg@8 ethers@6
ENV NODE_ENV=production
CMD ["node","ink/monitor.js"]
