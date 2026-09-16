/**
 * chainclock.js — sequencer time without blocking the mint send.
 *
 * SeaDrop compares block.timestamp to startTime. Waiting until we *see*
 * an open block is one block + one RTT late. HTTP getBlock on the send
 * pool at T+0 also delays broadcast (RH getBlock can take seconds).
 *
 * Near mint we subscribe to WSS newHeads on a separate socket. The header
 * already has timestamp, so we never call getBlock. The wait loop only
 * reads lastChainSkew in memory and fires on local clock + that offset.
 */
import WebSocket from 'ws';
import { logger } from './logger.js';
import { listWssEndpoints, sanitizeRpcUrl } from './rpcpool.js';

/**
 * @param {number} chainTs unix seconds from latest block
 * @param {number} [nowMs]
 */
export function chainSkewMs(chainTs, nowMs = Date.now()) {
  return Number(chainTs) * 1000 - nowMs;
}

/**
 * When to fire: startTime vs (local now + last measured skew).
 * @param {number} opensAt unix seconds
 * @param {number} skewMs
 * @param {number} [nowMs]
 */
export function msUntilChainOpen(opensAt, skewMs, nowMs = Date.now()) {
  return opensAt * 1000 - (nowMs + Number(skewMs || 0));
}

/**
 * @param {string|number|bigint|null|undefined} raw
 * @returns {number} unix seconds
 */
export function unixFromHeadField(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'bigint') return Number(raw);
  const s = String(raw);
  if (s.startsWith('0x') || s.startsWith('0X')) {
    try { return Number(BigInt(s)); } catch { return 0; }
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** Last sampled sequencer offset — mutate in place so wait/UI see live values. */
export const lastChainSkew = {
  at: 0,
  skewMs: 0,
  chainTs: 0,
  blockNumber: 0,
  source: '',
};

let lastSkewLogAt = 0;

/**
 * Apply a newHeads header (or HTTP block) to the in-memory clock.
 * Never awaits RPC — safe to call from a WSS message handler at T+0.
 * @param {{ timestamp?: string|number, number?: string|number, blockNumber?: string|number }} head
 * @param {{ nowMs?: number, source?: string }} [opts]
 */
export function applySequencerHead(head, opts = {}) {
  const chainTs = unixFromHeadField(head?.timestamp);
  const blockNumber = unixFromHeadField(head?.number ?? head?.blockNumber);
  if (!chainTs) return lastChainSkew;
  if (lastChainSkew.blockNumber && blockNumber && blockNumber < lastChainSkew.blockNumber) {
    return lastChainSkew;
  }
  const nowMs = opts.nowMs ?? Date.now();
  lastChainSkew.at = nowMs;
  lastChainSkew.skewMs = chainSkewMs(chainTs, nowMs);
  lastChainSkew.chainTs = chainTs;
  if (blockNumber) lastChainSkew.blockNumber = blockNumber;
  lastChainSkew.source = opts.source || 'wss';
  const payload = {
    event: 'chain_skew',
    skewMs: lastChainSkew.skewMs,
    chainTs,
    blockNumber: lastChainSkew.blockNumber,
    source: lastChainSkew.source,
  };
  if (Date.now() - lastSkewLogAt > 15_000) {
    lastSkewLogAt = Date.now();
    if (Math.abs(lastChainSkew.skewMs) >= 250) logger.warn('PC clock differs from chain', payload);
    else logger.info('sequencer clock vs PC', payload);
  }
  return lastChainSkew;
}

/**
 * @param {string} data
 * @returns {object|null} newHeads result or null
 */
export function parseNewHeadsMessage(data) {
  try {
    const j = JSON.parse(String(data));
    const head = j?.params?.result;
    if (!head || head.timestamp == null) return null;
    return head;
  } catch {
    return null;
  }
}

/** @type {import('ws').WebSocket | null} */
let _socket = null;
let _running = false;
let _epIndex = 0;
let _reconnectTimer = null;
let _subId = 1;

function clearReconnect() {
  if (_reconnectTimer) clearTimeout(_reconnectTimer);
  _reconnectTimer = null;
}

function closeSocket() {
  const s = _socket;
  _socket = null;
  if (!s) return;
  try { s.removeAllListeners?.(); } catch { /* ignore */ }
  try { s.close(); } catch { /* ignore */ }
}

function scheduleReconnect() {
  if (!_running || _reconnectTimer) return;
  _epIndex += 1;
  _reconnectTimer = setTimeout(() => {
    _reconnectTimer = null;
    if (_running) connectSocket();
  }, 400);
}

function connectSocket() {
  if (!_running) return;
  const list = listWssEndpoints();
  if (!list.length) {
    logger.warn('no WSS URL for sequencer clock — HTTP skew only', { event: 'seq_clock_no_wss' });
    return;
  }
  const ep = list[_epIndex % list.length];
  closeSocket();
  logger.info('sequencer clock WSS connecting', {
    event: 'seq_clock_connect',
    label: ep.label,
    url: sanitizeRpcUrl(ep.url),
  });
  let socket;
  try {
    socket = new WebSocket(ep.url, { handshakeTimeout: 8000 });
  } catch (e) {
    logger.warn('sequencer clock WSS open failed', {
      event: 'seq_clock_open_fail',
      error: e.message || String(e),
    });
    scheduleReconnect();
    return;
  }
  _socket = socket;
  socket.on('unexpected-response', (_req, res) => {
    logger.warn('sequencer clock WSS HTTP ' + res.statusCode, { event: 'seq_clock_http' });
    scheduleReconnect();
  });
  socket.on('error', () => {
    // Handshake 429 must not crash the process.
    if (_socket === socket) scheduleReconnect();
  });
  socket.on('close', () => {
    if (_running && _socket === socket) {
      logger.warn('sequencer clock WSS closed', { event: 'seq_clock_close', label: ep.label });
      scheduleReconnect();
    }
  });
  socket.on('open', () => {
    if (_socket !== socket || !_running) return;
    _subId += 1;
    try {
      socket.send(JSON.stringify({
        jsonrpc: '2.0',
        id: _subId,
        method: 'eth_subscribe',
        params: ['newHeads'],
      }));
    } catch {
      scheduleReconnect();
    }
  });
  socket.on('message', (data) => {
    if (_socket !== socket || !_running) return;
    const head = parseNewHeadsMessage(data);
    if (head) applySequencerHead(head, { source: 'wss' });
  });
}

/**
 * Open a dedicated newHeads socket. Never blocks the caller (T+0 safe).
 * Idempotent. Does not use the HTTP send pool.
 */
export function startSequencerClock() {
  if (_running) return;
  _running = true;
  _epIndex = 0;
  connectSocket();
}

/** Drop the clock socket after broadcast so we do not sit on WSS for hours. */
export function stopSequencerClock() {
  _running = false;
  clearReconnect();
  closeSocket();
}

export function sequencerClockRunning() {
  return _running;
}
