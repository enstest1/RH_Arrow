import 'dotenv/config';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ethers } from 'ethers';
import { makeProvider } from './provider.js';
import { PATTERNS, patternById } from './patterns.js';
import { findMintMethod, parseMintInput, readPublicPhase } from './mintfind.js';
import { buildManual } from './manual.js';
import { readAutoStatus, saveSettings, getSettings, startWatching, stopWatching } from './autobuy.js';
import { validateSettings } from './swaprules.js';
import { logger, logDir } from './logger.js';
import {
  waitUntilPublic,
  estimateGasWithFallback,
  readFeesOrFallback,
  broadcastWithRetry,
  fallbackGasLimit,
  sampleChainSkew,
  lastChainSkew,
  sleepUntilChainOpen,
  stopSequencerClock,
  msUntilChainOpen,
} from './mintsend.js';
import {
  MAX_LIVE_BROADCASTS,
  shouldRetryMint,
  readMintRetryState,
  waitForReceipt,
  receiptOk,
  RECEIPT_PENDING_EXTEND_MS,
} from './mintretry.js';
import { probeRpcEndpoints } from './rpchealth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || process.env.UI_PORT || 4663);
const HOST = process.env.BIND_HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const DASH_TOKEN = process.env.DASH_TOKEN || '';

const haveKey = () => { const k = process.env.PRIVATE_KEY; return !!k && !k.includes('YOUR'); };
const walletOrNull = () => haveKey() ? new ethers.Wallet(process.env.PRIVATE_KEY, makeProvider()) : null;

// Active session: which contract + pattern the user has loaded.
let session = {
  address: process.env.CONTRACT_ADDRESS || '',
  patternId: 'thirdweb-drop',      // default; overwritten by detect
  priceEth: process.env.PRICE_PER_UNIT_ETH || '0', // used by non-thirdweb + manual
  qty: BigInt(process.env.MINT_QUANTITY || '1'),
  manualSig: '',                   // e.g. "mint(uint256)" — when set, overrides pattern
  useManual: false,
  waitPublic: true,            // poll until public; skip allowlist/site-only
};
/** Tiny RH gas pad so a full-qty mint does not leave the wallet unable to send. */
const MINT_GAS_PAD_ETH = process.env.MINT_GAS_PAD_ETH || '0.00002';
let state = { running:false, log:[], txHash:null, done:false, ok:null };
/** Independent HTTP/WSS probe cache so /api/status does not hit every provider every 4s. */
let rpcHealthCache = { at: 0, data: null };

async function getRpcHealth(force = false) {
  if (!force && rpcHealthCache.data && Date.now() - rpcHealthCache.at < 20_000) {
    return rpcHealthCache.data;
  }
  const data = await probeRpcEndpoints();
  rpcHealthCache = { at: Date.now(), data };
  logger.info('rpc health', {
    event: 'rpc_health',
    httpOk: data.httpOk,
    httpTotal: data.httpTotal,
    wssOk: data.wssOk,
    wssTotal: data.wssTotal,
    ok: data.ok,
  });
  return data;
}
/** UI ring buffer + Winston file so dry-runs leave reviewable data. */
const log = (m, meta = {}) => {
  state.log.push(`[${new Date().toLocaleTimeString()}] ${m}`);
  if (state.log.length > 300) state.log.shift();
  const { level = 'info', ...rest } = meta;
  logger.log(level, m, { event: rest.event || 'ui', ...rest });
};

function contractFor(providerOrWallet) {
  const p = patternById(session.patternId);
  if (!p) throw new Error('no pattern selected');
  return { c: new ethers.Contract(session.address, p.abi, providerOrWallet), p };
}

async function detect({ address, txHash, input }) {
  const provider = makeProvider();
  const pasted = (input || address || '').trim();
  const parsed = pasted ? parseMintInput(pasted) : { kind: 'empty' };
  // Allow OpenSea URLs in the address box; a standalone 64-byte hex is a mint tx.
  const resolvedInput = parsed.kind === 'tx' && !txHash ? pasted : pasted;
  const result = {
    address: parsed.kind === 'address' ? parsed.address : (address || null),
    patternId: null, label: null, via: null, error: null, method: null,
    notes: [], gated: null, siteOnly: null, manualSig: null,
  };
  try {
    const found = await findMintMethod(provider, {
      address: parsed.kind === 'address' ? parsed.address : address,
      txHash: txHash || (parsed.kind === 'tx' ? parsed.txHash : null),
      input: resolvedInput || undefined,
    });
    Object.assign(result, found);
    if (found?.address) result.address = found.address;
    if (found?.patternId) {
      result.label = patternById(found.patternId)?.label || found.method;
      session.address = found.address;
      session.patternId = found.patternId;
      session.useManual = false;
      session.manualSig = '';
    } else if (found?.manualSig && found.address) {
      session.address = found.address;
      session.manualSig = found.manualSig;
      session.useManual = true;
      result.via = found.via;
      result.method = found.manualSig;
    } else if (!result.error) {
      result.error = 'Could not identify the mint method. Paste the collection 0x from OpenSea, or a mint tx hash.';
    }
    // Fill qty from on-chain max/wallet minus already minted — before the UI syncs the old input.
    const maxWallet = Number(found?.maxWallet || 0);
    if (maxWallet > 0 && (found?.patternId || found?.manualSig)) {
      let remaining = maxWallet;
      const w = walletOrNull();
      if (w && found.patternId === 'seadrop' && result.address) {
        try {
          const sd = new ethers.Contract(result.address,
            ['function getMintStats(address) view returns (uint256,uint256,uint256)'], provider);
          const [minted] = await sd.getMintStats(w.address);
          remaining = Math.max(0, maxWallet - Number(minted));
        } catch { /* keep maxWallet */ }
      }
      if (remaining > 0) session.qty = BigInt(remaining);
      result.maxWallet = maxWallet;
      result.qty = session.qty.toString();
      result.remaining = remaining;
    }
    result.opensAt = found?.publicOpensAt || null;
    result.endsAt = found?.publicEndsAt || null;
    result.methodUrl = found?.methodUrl || null;
    result.methodSig = found?.methodSig || found?.method || null;
    result.onchainPriceEth = found?.onchainPriceEth || null;
  } catch (e) { result.error = e.shortMessage || e.message; }
  logger.info('mint detect', {
    event: 'mint_detect',
    via: result.via,
    patternId: result.patternId,
    method: result.method,
    address: result.address,
    gated: result.gated,
    siteOnly: result.siteOnly,
    maxWallet: result.maxWallet || null,
    qty: result.qty || null,
    opensAt: result.opensAt || null,
    onchainPriceEth: result.onchainPriceEth || null,
    methodUrl: result.methodUrl || null,
    error: result.error || null,
  });
  return result;
}

// Unified: build the mint calldata + value, using manual signature if set, else pattern.
async function buildCall(providerOrWallet, receiver) {
  if (session.useManual && session.manualSig.trim()) {
    const b = buildManual(session.manualSig, receiver, session.qty, session.priceEth);
    return { data: b.data, value: b.value, to: session.address, notes: b.notes, gated: false, fn: b.fn };
  }
  const { c, p } = contractFor(providerOrWallet);
  const built = await p.build(c, receiver, session.qty, { priceEth: session.priceEth });
  const to = built.to ?? session.address;
  const data = built.data ?? c.interface.encodeFunctionData(built.fn, built.args);
  return {
    data, value: built.value, to, notes: built.notes, gated: built.gated, fn: built.fn,
    onchainPriceEth: built.onchainPriceEth ?? null,
    maxWallet: built.maxWallet ?? null,
    publicOpensAt: built.publicOpensAt ?? null,
    publicEndsAt: built.publicEndsAt ?? null,
    methodUrl: built.methodUrl ?? null,
    methodSig: built.methodSig ?? built.fn ?? null,
    methodSelector: built.methodSelector ?? null,
  };
}

async function readStatus() {
  const provider = makeProvider();
  const manualActive = session.useManual && session.manualSig.trim();
  const out = { connected:false, hasKey:haveKey(), address:session.address,
    patternId:session.patternId,
    patternLabel: manualActive ? ('MANUAL: '+session.manualSig.split('(')[0].trim())
      : patternById(session.patternId)?.label,
    manualSig: session.manualSig, useManual: session.useManual,
    wallet:null, balanceEth:null, notes:null, gated:null, minted:null, maxSupply:null, youMinted:null,
    priceEth:session.priceEth, qty:session.qty.toString(),
    onchainPriceEth:null, waitPublic: session.waitPublic, publicPhase:null, siteOnly:null,
    maxWallet:null, remaining:null, opensAt:null, endsAt:null,
    chainSkewMs: lastChainSkew.skewMs || 0, chainTs: lastChainSkew.chainTs || null,
    chainClockSource: lastChainSkew.source || null,
    methodUrl:null, methodSig:null, methodSelector:null,
    needEth:null, gasPadEth:MINT_GAS_PAD_ETH, balanceOk:null, balanceShortEth:null,
    rpcHealth: rpcHealthCache.data };
  try { out.chainId = (await provider.getNetwork()).chainId.toString(); out.connected = true; }
  catch (e) { out.error='connect: '+(e.shortMessage||e.code||e.message); return out; }
  if (!rpcHealthCache.data) getRpcHealth(true).catch(() => {});
  // SeaDrop uses block.timestamp, not this PC and not OpenSea's page. Refresh at most every 30s.
  if (!lastChainSkew.at || Date.now() - lastChainSkew.at > 30_000) {
    await sampleChainSkew(provider).catch(() => {});
  }
  out.chainSkewMs = lastChainSkew.skewMs || 0;
  out.chainTs = lastChainSkew.chainTs || null;
  out.chainClockSource = lastChainSkew.source || null;

  // Always surface wallet + balance when a key is loaded (even before Detect).
  try {
    const w = walletOrNull();
    if (w) {
      out.wallet = w.address;
      try { out.balanceEth = ethers.formatEther(await provider.getBalance(w.address)); } catch {}
    }
  } catch {}

  if (!session.address) { out.error='No contract loaded. Enter an address and Detect.'; return out; }

  try {
    const w = walletOrNull();
    const receiver = w ? w.address : ethers.ZeroAddress;
    out.mode = manualActive ? 'manual' : 'pattern';
    // ERC721 supply reads work for most collections regardless of mint pattern.
    try {
      const erc = new ethers.Contract(session.address, [
        'function totalSupply() view returns (uint256)',
        'function maxSupply() view returns (uint256)',
      ], provider);
      out.minted = (await erc.totalSupply()).toString();
      try { out.maxSupply = (await erc.maxSupply()).toString(); } catch {}
    } catch {}
    // SeaDrop: per-wallet mint count + collection cap from getMintStats.
    if (session.patternId === 'seadrop' && !manualActive && w) {
      try {
        const sd = new ethers.Contract(session.address,
          ['function getMintStats(address) view returns (uint256,uint256,uint256)'], provider);
        const [minterNumMinted,, maxSup] = await sd.getMintStats(w.address);
        out.youMinted = minterNumMinted.toString();
        if (out.maxSupply == null) out.maxSupply = maxSup.toString();
      } catch {}
    }
    // build a preview (reads live price/phase for thirdweb; encodes manual sig if set)
    try {
      const built = await buildCall(provider, receiver);
      out.notes = built.notes; out.gated = built.gated;
      out.onchainPriceEth = built.onchainPriceEth;
      out.valueEth = ethers.formatEther(built.value);
      out.maxWallet = built.maxWallet;
      out.opensAt = built.publicOpensAt;
      out.endsAt = built.publicEndsAt;
      out.methodUrl = built.methodUrl;
      out.methodSig = built.methodSig;
      out.methodSelector = built.methodSelector;
    } catch (e) { out.buildError = e.shortMessage || e.message; }
    try {
      out.publicPhase = await readPublicPhase(provider, {
        address: session.address, patternId: session.patternId,
      });
      if (out.publicPhase?.siteOnly) out.siteOnly = true;
      if (out.gated == null && out.publicPhase?.siteOnly) out.gated = true;
      if (out.maxWallet == null && out.publicPhase?.maxWallet != null) out.maxWallet = out.publicPhase.maxWallet;
      if (out.opensAt == null && out.publicPhase?.publicOpensAt) out.opensAt = out.publicPhase.publicOpensAt;
      if (out.endsAt == null && out.publicPhase?.publicEndsAt) out.endsAt = out.publicPhase.publicEndsAt;
      if (!out.methodUrl && out.publicPhase?.methodUrl) out.methodUrl = out.publicPhase.methodUrl;
      if (!out.methodSig && out.publicPhase?.methodSig) out.methodSig = out.publicPhase.methodSig;
      if (!out.onchainPriceEth && out.publicPhase?.onchainPriceEth) out.onchainPriceEth = out.publicPhase.onchainPriceEth;
    } catch { /* phase clock is advisory */ }
    if (out.maxWallet != null && out.youMinted != null) {
      out.remaining = Math.max(0, Number(out.maxWallet) - Number(out.youMinted));
    } else if (out.maxWallet != null) {
      out.remaining = Number(out.maxWallet);
    }
    // Need mint value + a dust gas pad. RH gas is cheap; missing this is why dust wallets look "ready".
    try {
      const mintWei = out.valueEth != null ? ethers.parseEther(String(out.valueEth)) : 0n;
      const padWei = ethers.parseEther(MINT_GAS_PAD_ETH);
      const needWei = mintWei + padWei;
      out.needEth = ethers.formatEther(needWei);
      if (out.balanceEth != null) {
        const balWei = ethers.parseEther(String(out.balanceEth));
        out.balanceOk = balWei >= needWei;
        out.balanceShortEth = balWei >= needWei ? '0' : ethers.formatEther(needWei - balWei);
      }
    } catch { /* display-only */ }
  } catch (e) { out.readError = e.shortMessage || e.message; }
  return out;
}

async function doMint({ dryRun }) {
  if (state.running) return;
  state = { running:true, log:[], txHash:null, done:false, ok:null };
  logger.info(dryRun ? 'mint dry-run started' : 'mint live started', {
    event: dryRun ? 'mint_dryrun' : 'mint_live',
    address: session.address,
    patternId: session.patternId,
    waitPublic: session.waitPublic,
    qty: session.qty.toString(),
  });
  try {
    const w = walletOrNull(); if (!w) { log('❌ no PRIVATE_KEY in .env', { level: 'error', event: 'mint_nokey' }); throw new Error('nokey'); }
    if (!session.address) { log('❌ no contract loaded', { level: 'error', event: 'mint_noaddr' }); throw new Error('noaddr'); }
    const provider = w.provider;
    log(`contract ${session.address}`);
    // Server restart resets session.patternId to thirdweb — re-probe so we do not wait on the wrong ABI.
    try {
      const found = await findMintMethod(provider, { address: session.address });
      if (found?.patternId) {
        if (found.patternId !== session.patternId) {
          log('locked method ' + found.patternId + ' (session had ' + session.patternId + ')');
        }
        session.patternId = found.patternId;
        session.useManual = false;
        if (found.publicOpensAt) log('public opens ' + new Date(found.publicOpensAt * 1000).toISOString());
      } else if (found?.manualSig) {
        session.manualSig = found.manualSig;
        session.useManual = true;
        log('locked manual ' + found.manualSig);
      }
    } catch (e) {
      log('⚠️ re-lock failed ' + (e.shortMessage || e.message) + ' — using ' + session.patternId);
    }
    const mode = session.useManual && session.manualSig.trim() ? 'manual signature' : ('pattern: '+(patternById(session.patternId)?.label||'?'));
    log(mode);

    // Live mint never waits on estimateGas at T+0 — that is what missed Dynamocats.
    // Gas does not buy RH priority; a padded limit is signed locally and we broadcast.
    const gasLimit = fallbackGasLimit(session.patternId);
    let fees = { maxFeePerGas: ethers.parseUnits('0.2', 'gwei'), priority: ethers.parseUnits('0.01', 'gwei'), via: 'preset' };
    let nonce = null;
    let chainId = 4663n;
    let lastPrepAt = 0;
    let cachedBuilt = null;
    let signedRaw = null;
    let txReq = null;

    const refreshPrep = async (force) => {
      if (!force && Date.now() - lastPrepAt < 2000) return;
      lastPrepAt = Date.now();
      try {
        const [n, f, net, builtPrep] = await Promise.all([
          provider.getTransactionCount(w.address, 'pending'),
          readFeesOrFallback(provider, { log: () => {} }),
          provider.getNetwork(),
          buildCall(w, w.address),
        ]);
        nonce = n;
        fees = f;
        chainId = net.chainId;
        cachedBuilt = builtPrep;
      } catch (e) {
        log('⚠️ prep RPC ' + (e.shortMessage || e.message) + ' — will use last/preset at send');
      }
    };

    const signNow = async () => {
      await refreshPrep(true);
      if (!cachedBuilt || nonce == null) return;
      txReq = {
        to: cachedBuilt.to ?? session.address,
        data: cachedBuilt.data,
        value: cachedBuilt.value,
        gasLimit,
        nonce,
        type: 2,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.priority,
        chainId,
      };
      signedRaw = await w.signTransaction(txReq);
      log('pre-signed nonce ' + nonce + ' — T+0 is broadcast only');
    };

    if (session.waitPublic && !dryRun) {
      log('live send: skip estimateGas, gas limit ' + gasLimit.toString() + ' (FCFS — estimate would add RPC delay)');
      await refreshPrep(true);
      if (cachedBuilt) {
        const bal = await provider.getBalance(w.address);
        const needWei = cachedBuilt.value + ethers.parseEther(MINT_GAS_PAD_ETH);
        if (bal < needWei) {
          log('❌ wallet short: have ' + ethers.formatEther(bal) + ' ETH, need ' + ethers.formatEther(needWei) + ' ETH', {
            level: 'error', event: 'mint_balance_short',
          });
          throw new Error('short');
        }
      }
      await waitUntilPublic(provider, { address: session.address, patternId: session.patternId }, {
        log,
        keepClock: true,
        onTick: async (phase) => {
          if (phase.near) { await signNow(); return; }
          if (!phase.publicOpensAt) return;
          const left = phase.publicOpensAt - Math.floor(Date.now() / 1000);
          if (left <= 20) await refreshPrep(false);
        },
      });
      let lastOpensAt = null;
      // Up to 3 broadcasts. New nonce only after a mined revert if still mintable.
      for (let attempt = 1; attempt <= MAX_LIVE_BROADCASTS; attempt++) {
        if (!signedRaw) await signNow();
        if (!signedRaw) throw new Error('presign failed');
        const usedNonce = txReq.nonce;
        log('broadcast ' + attempt + '/' + MAX_LIVE_BROADCASTS + ' nonce ' + usedNonce);
        const resp = await broadcastWithRetry(w, txReq || {}, { log, raw: signedRaw });
        state.txHash = resp.hash;
        log('tx ' + resp.hash, { event: 'mint_broadcast', txHash: resp.hash, attempt });

        let receipt = await waitForReceipt(provider, resp.hash);
        if (!receipt) {
          let latestNonce;
          try { latestNonce = await provider.getTransactionCount(w.address, 'latest'); } catch { latestNonce = null; }
          if (latestNonce != null && latestNonce <= usedNonce) {
            // Same nonce unused — resubmit the same raw tx, do not bump nonce.
            log('⚠️ no receipt, nonce still unused — resubmitting same tx');
            await broadcastWithRetry(w, txReq || {}, { log, raw: signedRaw });
            receipt = await waitForReceipt(provider, resp.hash);
          } else {
            log('⚠️ no receipt yet, nonce consumed — waiting longer (not sending a second nonce)');
            receipt = await waitForReceipt(provider, resp.hash, { timeoutMs: RECEIPT_PENDING_EXTEND_MS });
          }
        }

        const stats = await readMintRetryState(provider, { nft: session.address, minter: w.address });
        if (stats.opensAt) lastOpensAt = stats.opensAt;
        if (stats.youMinted != null && Number(stats.youMinted) > 0) {
          state.ok = true;
          log('✅ wallet minted ' + stats.youMinted + (receipt ? (' block ' + receipt.blockNumber) : ''), {
            event: 'mint_confirmed', txHash: resp.hash, blockNumber: receipt?.blockNumber, attempt,
          });
          return;
        }
        if (receiptOk(receipt)) {
          state.ok = true;
          log('✅ CONFIRMED block ' + receipt.blockNumber, {
            event: 'mint_confirmed', txHash: resp.hash, blockNumber: receipt.blockNumber, attempt,
          });
          return;
        }
        // New nonce only after a mined revert. Pending/no receipt → do not double-send.
        if (!receipt) {
          log('❌ no receipt — not sending a second nonce', { level: 'error', event: 'mint_no_receipt', txHash: resp.hash, attempt });
          state.ok = false;
          return;
        }

        const decision = shouldRetryMint({
          attempt,
          maxAttempts: MAX_LIVE_BROADCASTS,
          confirmed: false,
          youMinted: stats.youMinted,
          maxWallet: stats.maxWallet,
          totalSupply: stats.totalSupply,
          maxSupply: stats.maxSupply,
          publicEnded: stats.publicEnded,
          statsFailed: stats.statsFailed,
        });
        logger.info('mint attempt outcome', {
          event: 'mint_retry_decision',
          attempt,
          reason: decision.reason,
          retry: decision.retry,
          reverted: !!(receipt && !receiptOk(receipt)),
          youMinted: stats.youMinted,
          totalSupply: stats.totalSupply,
          maxSupply: stats.maxSupply,
        });
        if (receipt) {
          log('❌ REVERTED block ' + receipt.blockNumber + ' — ' + decision.reason, {
            level: 'error', event: 'mint_reverted', txHash: resp.hash, blockNumber: receipt.blockNumber, attempt,
          });
        }
        if (!decision.retry) {
          state.ok = false;
          return;
        }
        signedRaw = null;
        txReq = null;
        const waitOpen = lastOpensAt && msUntilChainOpen(lastOpensAt, lastChainSkew.skewMs || 0) > 0;
        if (waitOpen) {
          log('still early — waiting sequencer clock then retry nonce ' + (Number(usedNonce) + 1));
          await sleepUntilChainOpen(lastOpensAt, { log });
        } else {
          log('public still mintable — retrying immediately with next nonce');
        }
      }
      state.ok = false;
      return;
    }

    const built = cachedBuilt || await buildCall(w, w.address);
    built.notes?.forEach(n=>log('  '+n));
    if (built.gated) log('⚠️ this phase is allowlist-gated — an empty proof will likely revert. Use the official site, or wait for public.');

    const to = built.to ?? session.address;
    const data = built.data;
    const value = built.value;
    if (to !== session.address) log('SeaDrop call → ' + to);
    if (built.methodUrl) log('method ' + (built.methodSig || 'mint') + ' → ' + built.methodUrl);

    if (dryRun || !session.waitPublic) {
      const bal = await provider.getBalance(w.address);
      const padWei = ethers.parseEther(MINT_GAS_PAD_ETH);
      const needWei = value + padWei;
      if (bal < needWei) {
        const msg = `wallet short: have ${ethers.formatEther(bal)} ETH, need ${ethers.formatEther(needWei)} ETH (mint + ${MINT_GAS_PAD_ETH} gas pad)`;
        log('❌ ' + msg, { level: 'error', event: 'mint_balance_short', haveEth: ethers.formatEther(bal), needEth: ethers.formatEther(needWei) });
        if (!dryRun) throw new Error('short');
      }
    }

    const txProbe = { to, data, value, from: w.address };
    if (dryRun) {
      const gas = await estimateGasWithFallback(provider, txProbe, { log, patternId: session.patternId });
      log(`dry-run gas ${gas.gasLimit.toString()} (${gas.via}) — live mint skips this wait`);
      log('✅ dry run — call built, nothing sent', { event: 'mint_dryrun_ok', address: session.address });
      state.ok = true;
      return;
    }

    // T+0: no estimateGas, no extra fee/nonce round-trip if prep already ran.
    if (nonce == null) {
      try { nonce = await provider.getTransactionCount(w.address, 'pending'); }
      catch (e) {
        log('⚠️ nonce RPC ' + (e.shortMessage || e.message) + ' — retrying');
        nonce = await provider.getTransactionCount(w.address, 'pending');
      }
    }
    log(`send ${ethers.formatEther(value)} ETH | gas limit ${gasLimit.toString()} (preset, no estimate) | nonce ${nonce}`);
    const resp = await broadcastWithRetry(w, {
      to, data, value, gasLimit, nonce, type: 2,
      maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.priority, chainId,
    }, { log });
    state.txHash = resp.hash; log('tx '+resp.hash, { event: 'mint_broadcast', txHash: resp.hash });
    const r = await resp.wait();
    state.ok = !!(r && r.status === 1);
    log(state.ok ? `✅ CONFIRMED block ${r.blockNumber}` : `❌ ${r ? 'REVERTED block '+r.blockNumber : 'no receipt yet'}` , {
      level: state.ok ? 'info' : 'error',
      event: state.ok ? 'mint_confirmed' : 'mint_reverted',
      txHash: resp.hash,
      blockNumber: r.blockNumber,
    });
  } catch (x) {
    if (!['nokey','noaddr','short'].includes(x.message)) log('❌ '+(x.shortMessage||x.message), { level: 'error', event: 'mint_error' });
    state.ok=false;
  }
  finally {
    try { stopSequencerClock(); } catch { /* idle */ }
    state.done = true; state.running = false;
  }
}

const json = (res,code,obj) => { res.writeHead(code,{'Content-Type':'application/json'}); res.end(JSON.stringify(obj)); };
async function body(req){ return new Promise(r=>{ let d=''; req.on('data',c=>d+=c); req.on('end',()=>{ try{r(JSON.parse(d||'{}'))}catch{r({})} }); }); }

const server = http.createServer(async (req,res) => {
  try {
    if (DASH_TOKEN) { const u=new URL(req.url,'http://x');
      if (u.searchParams.get('token')!==DASH_TOKEN){ res.writeHead(401); return res.end('unauthorized — append ?token=YOUR_DASH_TOKEN'); }
      req.url = u.pathname; }
    if (req.method==='GET' && (req.url==='/'||req.url==='/index.html')) {
      const html = await readFile(path.join(__dirname,'ui.html')); res.writeHead(200,{'Content-Type':'text/html'}); return res.end(html); }
    if (req.method==='GET' && req.url==='/api/patterns') return json(res,200,PATTERNS.map(p=>({id:p.id,label:p.label})));
    if (req.method==='GET' && req.url==='/api/status') return json(res,200,await readStatus());
    if (req.method==='GET' && req.url==='/api/rpc-health') return json(res,200, await getRpcHealth(true));
    if (req.method==='GET' && req.url==='/api/log') return json(res,200,{...state, logDir: logDir()});
    if (req.method==='POST' && req.url==='/api/detect') { const b=await body(req); return json(res,200, await detect(b)); }
    if (req.method==='POST' && req.url==='/api/session') { const b=await body(req);
      if (b.address!=null) session.address=b.address.trim();
      if (b.patternId!=null) session.patternId=b.patternId;
      if (b.priceEth!=null) session.priceEth=String(b.priceEth);
      if (b.qty!=null) session.qty=BigInt(b.qty||'1');
      if (b.manualSig!=null) session.manualSig=b.manualSig.trim();
      if (b.useManual!=null) session.useManual=!!b.useManual;
      if (b.waitPublic!=null) session.waitPublic=!!b.waitPublic;
      return json(res,200,{ok:true, session:{...session, qty:session.qty.toString()}}); }
    if (req.method==='POST' && req.url==='/api/validate-sig') { const b=await body(req);
      const sig = (b.sig||'').trim();
      if (!sig) return json(res,200,{ok:false, error:'Empty signature.'});
      if (/^mintSeaDrop/i.test(sig)) {
        return json(res,200,{ok:false,
          error:'mintSeaDrop is only callable by the SeaDrop contract — use Detect (SeaDrop) or mintPublic on SeaDrop, not mintSeaDrop on the NFT.'});
      }
      const fn = sig.split('(')[0].trim();
      for (const suffix of [' payable', '']) {
        try {
          const iface = new ethers.Interface([`function ${sig}${suffix}`]);
          const inputs = iface.getFunction(fn).inputs.map(i=>`${i.type} ${i.name||''}`.trim());
          return json(res,200,{ok:true, fn, inputs, payable: suffix.includes('payable')});
        } catch {}
      }
      return json(res,200,{ok:false, error:'Invalid signature. Examples: mint(uint256), mintTo(address,uint256).'}); }
    if (req.method==='POST' && req.url==='/api/dryrun') { doMint({dryRun:true}); return json(res,200,{started:true}); }
    if (req.method==='POST' && req.url==='/api/mint') { doMint({dryRun:false}); return json(res,200,{started:true}); }
    if (req.method==='GET' && req.url==='/api/auto/status') return json(res,200, await readAutoStatus());
    if (req.method==='POST' && req.url==='/api/auto/settings') { const b=await body(req);
      const s=saveSettings(b); return json(res,200,{ok:true, settings:s, errors:validateSettings(s)}); }
    if (req.method==='POST' && req.url==='/api/auto/start') { const s=getSettings();
      const errors=validateSettings(s); if (errors.length) return json(res,200,{ok:false,errors});
      saveSettings({enabled:true}); return json(res,200, await startWatching()); }
    if (req.method==='POST' && req.url==='/api/auto/stop') { saveSettings({enabled:false});
      return json(res,200, stopWatching()); }
    res.writeHead(404); res.end('not found');
  } catch (e) { json(res,500,{error:e.message}); }
});
server.listen(PORT, HOST, () => {
  logger.info('control panel listening', { event: 'ui_listen', host: HOST, port: PORT, keyLoaded: haveKey(), logDir: logDir() });
  console.log('\n  rh-minter control panel on '+HOST+':'+PORT);
  if (HOST==='127.0.0.1') console.log('  Open http://localhost:'+PORT);
  else { console.log('  ⚠️ public bind — set DASH_TOKEN and open with ?token=...'); }
  console.log('  Key loaded:', haveKey()?'yes':'NO');
  console.log('  Logs:', logDir());
  getRpcHealth(true).then((h) => {
    console.log('  RPC HTTP:', h.httpOk + '/' + h.httpTotal, '| WSS:', h.wssOk + '/' + h.wssTotal);
  }).catch((e) => logger.error('rpc health probe failed', { event: 'rpc_health', message: e.message }));
});
