/**
 * mintretry.js — second/third live send after a miss. First shot stays T+0.
 *
 * Retry only when the wallet still has room and the collection is not sold out.
 * Never send a new nonce while the previous hash has no receipt (pending).
 * Gas is not raised — RH is FCFS.
 */
import { ethers } from 'ethers';
import { logger } from './logger.js';
import { readSeaDropPublicDrop } from './mintfind.js';
import { lastChainSkew } from './chainclock.js';

export const MAX_LIVE_BROADCASTS = 3;
export const RECEIPT_POLL_MS = 300;
export const RECEIPT_TIMEOUT_MS = 25_000;
export const RECEIPT_PENDING_EXTEND_MS = 40_000;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function chainNowSec() {
  return Math.floor((Date.now() + (lastChainSkew.skewMs || 0)) / 1000);
}

/**
 * @param {object} s
 * @returns {{ retry: boolean, reason: string }}
 */
export function shouldRetryMint(s) {
  const attempt = Number(s.attempt || 1);
  const maxAttempts = Number(s.maxAttempts || MAX_LIVE_BROADCASTS);
  if (s.confirmed) return { retry: false, reason: 'success' };
  if (attempt >= maxAttempts) return { retry: false, reason: 'max_attempts' };
  if (!s.statsFailed) {
    const maxSupply = s.maxSupply == null ? null : Number(s.maxSupply);
    const totalSupply = s.totalSupply == null ? null : Number(s.totalSupply);
    const youMinted = s.youMinted == null ? null : Number(s.youMinted);
    const maxWallet = s.maxWallet == null ? null : Number(s.maxWallet);
    if (maxSupply != null && maxSupply > 0 && totalSupply != null && totalSupply >= maxSupply) {
      return { retry: false, reason: 'sold_out' };
    }
    if (maxWallet != null && youMinted != null && youMinted >= maxWallet) {
      return { retry: false, reason: 'wallet_capped' };
    }
    if (s.publicEnded) return { retry: false, reason: 'ended' };
  }
  return { retry: true, reason: s.statsFailed ? 'stats_unknown' : 'still_mintable' };
}

/**
 * SeaDrop getMintStats + public window. Used after a receipt, never at T+0 before first send.
 * @param {import('ethers').Provider} provider
 * @param {{ nft: string, minter: string }} opts
 */
export async function readMintRetryState(provider, opts) {
  const out = {
    statsFailed: true,
    youMinted: null,
    totalSupply: null,
    maxSupply: null,
    maxWallet: null,
    opensAt: null,
    endsAt: null,
    publicOpen: false,
    publicEnded: false,
  };
  try {
    const nft = new ethers.Contract(opts.nft, [
      'function getMintStats(address) view returns (uint256,uint256,uint256)',
    ], provider);
    const [minterNumMinted, currentTotalSupply, maxSup] = await nft.getMintStats(opts.minter);
    out.youMinted = Number(minterNumMinted);
    out.totalSupply = Number(currentTotalSupply);
    out.maxSupply = Number(maxSup);
    out.statsFailed = false;
  } catch (e) {
    logger.warn('mint retry stats getMintStats failed', {
      event: 'mint_retry_stats',
      error: e.shortMessage || e.message,
    });
    try {
      const erc = new ethers.Contract(opts.nft, [
        'function totalSupply() view returns (uint256)',
        'function maxSupply() view returns (uint256)',
        'function balanceOf(address) view returns (uint256)',
      ], provider);
      out.totalSupply = Number(await erc.totalSupply());
      try { out.maxSupply = Number(await erc.maxSupply()); } catch { /* optional */ }
      try { out.youMinted = Number(await erc.balanceOf(opts.minter)); } catch { /* optional */ }
      out.statsFailed = out.youMinted == null;
    } catch { /* leave failed */ }
  }
  try {
    const drop = await readSeaDropPublicDrop(provider, opts.nft);
    if (drop.maxWallet != null) out.maxWallet = drop.maxWallet;
    out.opensAt = drop.startTime || null;
    out.endsAt = drop.endTime || null;
    const now = chainNowSec();
    out.publicEnded = !!(drop.endTime && now > drop.endTime);
    out.publicOpen = !!(drop.startTime && now >= drop.startTime && !out.publicEnded);
  } catch (e) {
    logger.warn('mint retry public drop read failed', {
      event: 'mint_retry_drop',
      error: e.shortMessage || e.message,
    });
  }
  if (out.maxWallet == null) out.maxWallet = 1;
  return out;
}

/**
 * Poll receipt. Do not hang forever on waitForTransaction.
 * @param {import('ethers').Provider} provider
 * @param {string} hash
 * @param {{ timeoutMs?: number, pollMs?: number }} [opts]
 * @returns {Promise<import('ethers').TransactionReceipt | null>}
 */
export async function waitForReceipt(provider, hash, opts = {}) {
  if (!hash) return null;
  const timeoutMs = opts.timeoutMs ?? RECEIPT_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? RECEIPT_POLL_MS;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await provider.getTransactionReceipt(hash);
      if (r) return r;
    } catch { /* RPC blip — keep polling */ }
    await sleep(pollMs);
  }
  return null;
}

/**
 * @param {import('ethers').TransactionReceipt | null} receipt
 */
export function receiptOk(receipt) {
  if (!receipt) return false;
  return Number(receipt.status) === 1;
}
