/**
 * live-arm.js — ARM existing auto-buy and keep watching. No manual txs.
 * Logs sanitized status only.
 */
import 'dotenv/config';
import { startWatching, readAutoStatus, stopWatching, log } from '../src/autobuy.js';
import { saveSettings } from '../src/autostate.js';

saveSettings({
  enabled: true,
  buySizeMode: 'auto-safe',
  totalBuyBudgetEth: process.env.TOTAL_BUY_BUDGET_ETH || '0.011',
  slippageTolerancePct: '15',
  targetSymbol: 'CLOCKIN',
});

log('[ARM] starting production watcher');
const r = await startWatching();
if (!r.ok) {
  console.log('[ARM] NOT ARMED', (r.errors || []).join(', '));
  process.exit(1);
}

async function tick() {
  const st = await readAutoStatus();
  const b = st.budget || {};
  console.log('[LIVE]', JSON.stringify({
    armed: st.armed,
    autoBuy: st.autoBuyState || (st.armed ? 'ARMED' : 'DISARMED'),
    target: st.targetSymbol,
    mode: st.scannerMode,
    health: st.scannerHealth,
    httpHead: st.httpHead,
    liveScanned: st.latestLiveScannedBlock,
    liveLag: st.liveLag,
    wssLast: st.wssLastBlock,
    wssLag: st.wssLag,
    bgLag: st.backgroundLag,
    activeHttp: st.activeHttpProvider,
    activeWss: st.activeWssProvider,
    x: st.xPoll?.healthy,
    pending: st.pendingTarget?.symbol || st.pendingTarget?.contract || null,
    budget: b.safeTokenInputEth || st.safeTokenInputEth || null,
    sent: st.buys?.length || 0,
  }));
}

await tick();
const iv = setInterval(() => { tick().catch(() => {}); }, 8000);

function shutdown() {
  clearInterval(iv);
  stopWatching();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
