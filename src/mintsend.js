/**
 * mintsend.js — live-send helpers. Last Dynamocats miss was estimateGas
 * rpc_timeout with no retry, so we never signed. Timeouts are not reverts.
 */
import { ethers } from 'ethers';
import { isRetryable, getHttpPool } from './rpcpool.js';
import { readPublicPhase } from './mintfind.js';
import {
  lastChainSkew,
  chainSkewMs,
  msUntilChainOpen,
  applySequencerHead,
  startSequencerClock,
  stopSequencerClock,
} from './chainclock.js';

export { lastChainSkew, chainSkewMs, msUntilChainOpen, startSequencerClock, stopSequencerClock };

/** SeaDrop mintPublic is typically ~120–200k; pad so a slammed RPC cannot abort the send. */
export const FALLBACK_GAS_SEADROP = 400000n;
export const FALLBACK_GAS_DEFAULT = 350000n;

/**
 * @param {unknown} err
 * @returns {boolean}
 */
export function isRpcBlip(err) {
  return isRetryable(err);
}

/**
 * @param {string} [patternId]
 * @returns {bigint}
 */
export function fallbackGasLimit(patternId) {
  const env = process.env.GAS_LIMIT;
  if (env && /^\d+$/.test(String(env).trim())) return BigInt(env.trim());
  return patternId === 'seadrop' ? FALLBACK_GAS_SEADROP : FALLBACK_GAS_DEFAULT;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function errText(err) {
  return err?.shortMessage || err?.message || String(err);
}

/**
 * How long to sleep between chain reads while armed.
 * Hours-out: almost idle (one getPublicDrop / 10 min) so we do not burn dRPC/Alchemy.
 * Last 2 minutes: caller uses WSS newHeads (no HTTP). Last 5s: clock only.
 * @param {number|null} opensAt unix seconds
 * @param {number} now unix seconds
 */
export function waitPollMs(opensAt, now) {
  const floor = Math.max(80, Number(process.env.POLL_MS || 80));
  if (!opensAt) return 10_000;
  const left = opensAt - now;
  if (left > 3600) return 10 * 60 * 1000;
  if (left > 600) return 2 * 60 * 1000;
  if (left > 120) return 15_000;
  if (left > 15) return 400;
  if (left > 5) return 120;
  return floor;
}

/**
 * @param {import('ethers').Provider} provider
 * @param {{ to: string, data: string, value: bigint, from: string }} tx
 * @param {{ log: Function, patternId?: string, attempts?: number }} opts
 * @returns {Promise<{ gasLimit: bigint, via: string }>}
 */
export async function estimateGasWithFallback(provider, tx, opts) {
  const log = opts.log || (() => {});
  const attempts = Math.max(1, Number(opts.attempts || 3));
  const fallback = fallbackGasLimit(opts.patternId);
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const est = await provider.estimateGas(tx);
      const gasLimit = (est * 130n) / 100n;
      log(`gas estimate ${est.toString()} → limit ${gasLimit.toString()}`);
      return { gasLimit, via: 'estimate' };
    } catch (e) {
      lastErr = e;
      const msg = errText(e);
      if (!isRpcBlip(e)) {
        log('❌ would revert: ' + msg);
        log('   (phase not open / gated / wrong price / limit hit)');
        throw e;
      }
      log('⚠️ estimateGas ' + msg + ` (attempt ${i}/${attempts})`, {
        level: 'warn',
        event: 'mint_estimate_retry',
      });
      if (i < attempts) await sleep(120 * i);
    }
  }
  log('⚠️ estimateGas still timing out — sending with fallback gas ' + fallback.toString(), {
    level: 'warn',
    event: 'mint_gas_fallback',
  });
  return { gasLimit: fallback, via: 'fallback' };
}

/**
 * @param {import('ethers').Provider} provider
 * @param {{ log?: Function }} [opts]
 */
export async function readFeesOrFallback(provider, opts = {}) {
  const log = opts.log || (() => {});
  try {
    const fee = await provider.getFeeData();
    const suggested = fee.maxFeePerGas ?? fee.gasPrice ?? ethers.parseUnits('0.1', 'gwei');
    const maxFeePerGas = suggested * 2n;
    let priority = fee.maxPriorityFeePerGas ?? ethers.parseUnits('0.01', 'gwei');
    if (priority > maxFeePerGas) priority = maxFeePerGas;
    return { maxFeePerGas, priority, via: 'rpc' };
  } catch (e) {
    if (!isRpcBlip(e)) throw e;
    log('⚠️ fee RPC ' + errText(e) + ' — using 0.2 gwei fallback', { level: 'warn', event: 'mint_fee_fallback' });
    const maxFeePerGas = ethers.parseUnits('0.2', 'gwei');
    return { maxFeePerGas, priority: ethers.parseUnits('0.01', 'gwei'), via: 'fallback' };
  }
}

/**
 * Sleep in short slices until unix start. Fire time uses chain skew, not raw PC clock.
 * @param {number} opensAt unix seconds
 * @param {number} [nowMs]
 */
export function msUntilOpen(opensAt, nowMs = Date.now()) {
  return opensAt * 1000 - nowMs;
}

/**
 * HTTP getBlock — only far from T+0. Near mint, WSS newHeads owns the clock
 * so this never sits on the send pool.
 * @param {import('ethers').Provider} provider
 */
export async function sampleChainSkew(provider) {
  const block = await provider.getBlock('latest');
  return applySequencerHead({
    timestamp: block?.timestamp,
    number: block?.number,
  }, { source: 'http' });
}

/**
 * Wait until public is open. Far out: slow RPC in case they move startTime.
 * Last 2 minutes: WSS newHeads updates skew on a side socket (no HTTP).
 * Last 5s: local clock only — never await RPC (that would delay T+0).
 * @param {import('ethers').Provider} provider
 * @param {{ address: string, patternId?: string }} session
 * @param {{ log: Function, onTick?: Function, keepClock?: boolean }} opts
 */
export async function waitUntilPublic(provider, session, opts) {
  const log = opts.log;
  let lastDetail = '';
  let lastLogAt = 0;
  let opensAt = null;
  let tickedNear = false;
  let tickedMinute = false;
  let lastBgSkewAt = 0;

  try {
    for (;;) {
      const skewMs = lastChainSkew.skewMs || 0;
      const leftMs = opensAt ? msUntilChainOpen(opensAt, skewMs) : null;

      // Side-channel clock. Connecting is async; fire path never awaits it.
      if (opensAt && leftMs <= 120_000) startSequencerClock();

      if (opensAt && leftMs <= 0) {
        log('✅ chain clock hit public start (PC skew ' + Math.round(skewMs) + 'ms, via '
          + (lastChainSkew.source || 'http') + ')');
        return { open: true, siteOnly: false, detail: 'PUBLIC OPEN', publicOpensAt: opensAt };
      }

      // Last 5s: no getBlock, no getPublicDrop. WSS may still update lastChainSkew.
      if (opensAt && leftMs <= 5000) {
        if (!tickedNear && opts.onTick) {
          tickedNear = true;
          try { await opts.onTick({ publicOpensAt: opensAt, open: false, near: true }); } catch { /* prep */ }
        }
        const slice = Math.min(10, Math.max(0, msUntilChainOpen(opensAt, lastChainSkew.skewMs || 0)));
        if (slice > 0) await sleep(slice);
        continue;
      }

      // Last minute: do not await HTTP (getBlock can stall the send pool).
      if (opensAt && leftMs <= 60_000) {
        const wssFresh = lastChainSkew.source === 'wss' && Date.now() - lastChainSkew.at < 2500;
        // Background HTTP only if WSS is silent and we are still >15s out.
        if (!wssFresh && leftMs > 15_000 && Date.now() - lastBgSkewAt > 15_000) {
          lastBgSkewAt = Date.now();
          sampleChainSkew(provider).catch(() => {});
        }
        if (!tickedMinute && opts.onTick) {
          tickedMinute = true;
          try { await opts.onTick({ publicOpensAt: opensAt, open: false, near: false }); } catch { /* prep */ }
        }
        const untilFive = Math.max(20, msUntilChainOpen(opensAt, lastChainSkew.skewMs || 0) - 5000);
        await sleep(Math.min(250, untilFive));
        continue;
      }

      const [phase] = await Promise.all([
        readPublicPhase(provider, session),
        sampleChainSkew(provider).catch(() => lastChainSkew),
      ]);
      if (phase.open) {
        log('✅ ' + (phase.detail || 'public mint open'));
        return phase;
      }
      if (phase.publicOpensAt) opensAt = phase.publicOpensAt;
      const skewSec = ((lastChainSkew.skewMs || 0) / 1000).toFixed(2);
      const detail = phase.detail || 'waiting for public drop after team mint…';
      const clockNote = ' | chain vs PC ' + ((lastChainSkew.skewMs || 0) >= 0 ? '+' : '') + skewSec + 's';
      if (detail !== lastDetail || Date.now() - lastLogAt > 60_000) {
        log('⏳ ' + detail + clockNote);
        lastDetail = detail;
        lastLogAt = Date.now();
      }
      if (opts.onTick && (phase.publicOpensAt || opensAt)) {
        try { await opts.onTick(phase); } catch { /* prefetch is best-effort */ }
      }
      const chainNowSec = Math.floor((Date.now() + (lastChainSkew.skewMs || 0)) / 1000);
      const waitMs = waitPollMs(opensAt || phase.publicOpensAt || null, chainNowSec);
      const untilMinute = opensAt ? Math.max(20, msUntilChainOpen(opensAt, lastChainSkew.skewMs || 0) - 60_000) : waitMs;
      await sleep(Math.max(20, Math.min(waitMs, untilMinute)));
    }
  } finally {
    // Live mint keeps WSS up through broadcast + early-revert retries.
    if (!opts.keepClock) stopSequencerClock();
  }
}

/**
 * After an early revert, wait on sequencer clock only (no getPublicDrop).
 * @param {number} opensAt unix seconds
 * @param {{ log?: Function }} [opts]
 */
export async function sleepUntilChainOpen(opensAt, opts = {}) {
  const log = opts.log || (() => {});
  if (!opensAt) return;
  startSequencerClock();
  for (;;) {
    const left = msUntilChainOpen(opensAt, lastChainSkew.skewMs || 0);
    if (left <= 0) {
      log('✅ chain clock hit public start (retry wait)');
      return;
    }
    await sleep(Math.min(10, Math.max(0, left)));
  }
}

/**
 * Sign once, then race the same raw tx to every HTTP RPC. First hash wins.
 * @param {import('ethers').Wallet} wallet
 * @param {object} txReq
 * @param {{ log: Function, raw?: string }} opts
 */
export async function broadcastWithRetry(wallet, txReq, opts) {
  const log = opts.log;
  const raw = opts.raw || await wallet.signTransaction(txReq);
  const hashHint = ethers.Transaction.from(raw).hash;
  log(`pre-signed (nonce ${txReq?.nonce ?? '?'}) ${hashHint.slice(0, 12)}…`);
  try {
    const raced = await getHttpPool().sendRawRace(raw);
    if (raced.hash) {
      log('🚀 raced broadcast via ' + raced.label);
      return { hash: raced.hash, wait: () => wallet.provider.waitForTransaction(raced.hash) };
    }
    log('🚀 already known on ' + raced.label);
    return { hash: hashHint, wait: () => wallet.provider.waitForTransaction(hashHint) };
  } catch (e) {
    const msg = errText(e);
    if (/already known|known transaction/i.test(msg)) {
      log('tx already known ' + hashHint);
      return { hash: hashHint, wait: () => wallet.provider.waitForTransaction(hashHint) };
    }
    log('⚠️ race failed ' + msg + ' — sequential retry');
    return await sequentialBroadcast(wallet, raw, log);
  }
}

async function sequentialBroadcast(wallet, raw, log) {
  const attempts = 3;
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      log('🚀 broadcasting' + (i > 1 ? ` (retry ${i}, same nonce)` : '...'));
      return await wallet.provider.broadcastTransaction(raw);
    } catch (e) {
      lastErr = e;
      const msg = errText(e);
      if (/already known|known transaction/i.test(msg)) {
        const hash = ethers.Transaction.from(raw).hash;
        return { hash, wait: () => wallet.provider.waitForTransaction(hash) };
      }
      if (!isRpcBlip(e)) throw e;
      if (i < attempts) await sleep(80 * i);
    }
  }
  throw lastErr;
}
