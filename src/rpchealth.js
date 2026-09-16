/**
 * rpchealth.js — probe each HTTP/WSS URL on its own (not the failover pool).
 * Never logs full URLs; keys stay in sanitizeRpcUrl.
 * WSS uses the raw `ws` client so a 429 handshake cannot crash the process.
 */
import { ethers } from 'ethers';
import WebSocket from 'ws';
import {
  listHttpEndpoints,
  listWssEndpoints,
  sanitizeRpcUrl,
  CHAIN,
} from './rpcpool.js';

function withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error('rpc_timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

/**
 * @param {{ url: string, label: string }} ep
 * @param {number} timeoutMs
 */
async function probeHttp(ep, timeoutMs) {
  const t0 = Date.now();
  const p = new ethers.JsonRpcProvider(ep.url, CHAIN, { staticNetwork: true });
  try {
    const chainHex = await withTimeout(p.send('eth_chainId', []), timeoutMs);
    const blockHex = await withTimeout(p.send('eth_blockNumber', []), timeoutMs);
    const chainId = Number(chainHex);
    return {
      label: ep.label,
      urlSanitized: sanitizeRpcUrl(ep.url),
      ok: chainId === 4663,
      chainId,
      block: Number(blockHex),
      latencyMs: Date.now() - t0,
      error: chainId === 4663 ? null : 'wrong chainId',
    };
  } catch (e) {
    return {
      label: ep.label,
      urlSanitized: sanitizeRpcUrl(ep.url),
      ok: false,
      chainId: null,
      block: null,
      latencyMs: Date.now() - t0,
      error: e.shortMessage || e.message || String(e),
    };
  } finally {
    try { p.destroy?.(); } catch { /* ignore */ }
  }
}

/**
 * JSON-RPC eth_blockNumber over WebSocket. Handshake 429/401 must not throw unhandled.
 * @param {{ url: string, label: string }} ep
 * @param {number} timeoutMs
 */
function probeWss(ep, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    /** @type {import('ws').WebSocket | null} */
    let socket = null;
    const finish = (partial) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* ignore */ }
      resolve({
        label: ep.label,
        urlSanitized: sanitizeRpcUrl(ep.url),
        latencyMs: Date.now() - t0,
        block: null,
        ...partial,
      });
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'rpc_timeout' }), timeoutMs);
    try {
      socket = new WebSocket(ep.url, { handshakeTimeout: timeoutMs });
    } catch (e) {
      return finish({ ok: false, error: e.message || String(e) });
    }
    socket.on('unexpected-response', (_req, res) => {
      finish({ ok: false, error: 'HTTP ' + res.statusCode });
    });
    socket.on('error', (e) => {
      finish({ ok: false, error: e.message || String(e) });
    });
    socket.on('open', () => {
      try {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }));
      } catch (e) {
        finish({ ok: false, error: e.message || String(e) });
      }
    });
    socket.on('message', (data) => {
      try {
        const j = JSON.parse(String(data));
        if (j.error) return finish({ ok: false, error: j.error.message || 'rpc error' });
        const block = Number(j.result);
        finish({
          ok: Number.isFinite(block),
          block,
          error: Number.isFinite(block) ? null : 'bad block',
        });
      } catch (e) {
        finish({ ok: false, error: e.message || String(e) });
      }
    });
  });
}

/**
 * @param {number} [timeoutMs]
 */
export async function probeRpcEndpoints(timeoutMs = 7000) {
  const http = await Promise.all(listHttpEndpoints().map((ep) => probeHttp(ep, timeoutMs)));
  const wss = await Promise.all(listWssEndpoints().map((ep) => probeWss(ep, timeoutMs)));
  const httpOk = http.filter((r) => r.ok).length;
  const wssOk = wss.filter((r) => r.ok).length;
  return {
    ok: httpOk > 0,
    httpOk,
    httpTotal: http.length,
    wssOk,
    wssTotal: wss.length,
    http,
    wss,
    checkedAt: Date.now(),
  };
}
