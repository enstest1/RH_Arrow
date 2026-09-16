/**
 * drpc-live-check.js — read-only HTTP + WSS newHeads check. Never prints URLs/keys.
 */
import 'dotenv/config';
import { ethers } from 'ethers';
import { listHttpEndpoints, listWssEndpoints, makeFailoverProvider, getHttpPool, resetRpcPoolForTest } from '../src/rpcpool.js';
import { makeEventProvider } from '../src/provider.js';

const CHAIN = { chainId: 4663, name: 'robinhood' };

function findHttp(list, needle) {
  return list.find((e) => e.label.includes(needle));
}

async function jsonRpc(url, method, params = []) {
  const t0 = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  return { ms: Date.now() - t0, httpStatus: res.status, result: body.result, error: body.error };
}

const https = listHttpEndpoints();
const wss = listWssEndpoints();
console.log('[CHECK] HTTP endpoints', https.map((e) => e.label).join(', '));
console.log('[CHECK] WSS endpoints', wss.map((e) => e.label).join(', ') || 'none');

const drpcHttp = findHttp(https, 'drpc-http');
if (!drpcHttp) {
  console.log('[CHECK] HTTP dRPC NOT CONFIGURED');
  process.exit(1);
}

const cid = await jsonRpc(drpcHttp.url, 'eth_chainId');
const chainId = Number(cid.result);
console.log('[CHECK] CHAIN ID', chainId, 'latency=' + cid.ms + 'ms http=' + cid.httpStatus);
if (chainId !== 4663) {
  console.log('[CHECK] HTTP FAIL wrong chain');
  process.exit(1);
}

const heads = [];
for (let i = 0; i < 4; i++) {
  const n = await jsonRpc(drpcHttp.url, 'eth_blockNumber');
  const blk = Number(n.result);
  heads.push({ blk, ms: n.ms });
  if (i < 3) await new Promise((r) => setTimeout(r, 400));
}
const advancing = heads[heads.length - 1].blk > heads[0].blk || heads.some((h, i) => i && h.blk !== heads[0].blk);
console.log('[CHECK] HTTP HEAD', heads.map((h) => h.blk + '@' + h.ms + 'ms').join(' → '));
console.log('[CHECK] HTTP', advancing ? 'PASS advancing' : 'PASS (same-head window)');

const lastHex = '0x' + heads[heads.length - 1].blk.toString(16);
const byNum = await jsonRpc(drpcHttp.url, 'eth_getBlockByNumber', [lastHex, false]);
console.log('[CHECK] getBlockByNumber', byNum.result?.number ? 'PASS' : 'FAIL', 'latency=' + byNum.ms + 'ms');

resetRpcPoolForTest();
const poolProv = makeFailoverProvider();
const t0 = Date.now();
const viaPool = Number(await poolProv.getBlockNumber());
const snap = getHttpPool().snapshot();
console.log('[CHECK] FAILOVER POOL head=' + viaPool + ' active=' + snap.activeHttpProvider + ' latency=' + (Date.now() - t0) + 'ms');
if (snap.provider429) console.log('[CHECK] pool 429 on some endpoint (cooldown active)');

const drpcWss = wss.find((e) => e.label.includes('drpc-wss'));
if (!drpcWss) {
  console.log('[CHECK] WSS dRPC NOT CONFIGURED');
  process.exit(1);
}

const ws = makeEventProvider();
const label = ws?._rhLabel || 'unknown';
console.log('[CHECK] WSS provider label', label);
const seen = [];
let err = null;
const onBlock = (n) => { seen.push(Number(n)); };
const onErr = (e) => { err = e.shortMessage || e.message || 'wss_error'; };
ws.on('error', onErr);
try { ws.websocket?.on?.('error', onErr); } catch { /* ignore */ }
ws.on('block', onBlock);

const deadline = Date.now() + 12000;
while (Date.now() < deadline && seen.length < 5) {
  await new Promise((r) => setTimeout(r, 250));
}
const httpNow = Number(await jsonRpc(drpcHttp.url, 'eth_blockNumber').then((r) => Number(r.result)).catch(() => NaN));
const lastWss = seen.length ? seen[seen.length - 1] : null;
const wssLag = lastWss != null && Number.isFinite(httpNow) ? httpNow - lastWss : null;
console.log('[CHECK] WSS newHeads', seen.length ? seen.join(',') : 'NONE');
console.log('[CHECK] WSS count', seen.length, err ? 'err=' + err : '');
console.log('[CHECK] HTTP now', httpNow, 'WSS lag', wssLag);
try { ws.off?.('block', onBlock); } catch { /* ignore */ }
try { ws.destroy?.(); } catch { /* ignore */ }

const wssOk = seen.length >= 5 && (wssLag == null || wssLag <= 2);
console.log('[CHECK] WSS', wssOk ? 'PASS advancing newHeads' : 'FAIL');
process.exit(wssOk && chainId === 4663 ? 0 : 2);
