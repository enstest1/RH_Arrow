/**
 * mintfind.js — resolve an OpenSea URL / collection CA into a mint method.
 *
 * Goal: the operator does not name the function. We probe known drop types,
 * then read real mint txs (Transfer from zero), then rank a verified ABI.
 *
 * Site-only / allowlist drops cannot be filled without a merkle proof; we
 * mark those gated and wait for a public phase instead of guessing.
 */
import { ethers } from 'ethers';
import {
  SELECTOR_MAP, EVENT_TOPIC_MAP, SEADROP_ADDRESS, patternById,
  MINT_PUBLIC_SELECTOR, MINT_PUBLIC_SIG, explorerWriteUrl,
} from './patterns.js';

const BLOCKSCOUT = process.env.BLOCKSCOUT_URL || 'https://robinhoodchain.blockscout.com';
const NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const ZERO_TOPIC = ethers.zeroPadValue('0x00', 32).toLowerCase();
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)').toLowerCase();

/** Functions the NFT exposes that are not a user mint (SeaDrop-only, team). */
const SKIP_FN = /^(mintSeaDrop|_mint|ownerMint|teamMint|airdrop|reserve|devMint|adminMint)$/i;
const MINT_FN = /^(mint|claim|purchase|publicMint|mintPublic|mintTo|safeMint)/i;

/**
 * Parse a paste: 0x CA, 0x tx hash, or OpenSea collection/item URL.
 * @param {string} raw
 * @returns {{ kind: string, address?: string, txHash?: string, slug?: string, chainHint?: string, raw?: string }}
 */
export function parseMintInput(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { kind: 'empty' };
  if (/^0x[a-fA-F0-9]{64}$/.test(s)) return { kind: 'tx', txHash: s.toLowerCase() };
  if (/^0x[a-fA-F0-9]{40}$/.test(s)) {
    return { kind: 'address', address: ethers.getAddress(s) };
  }
  const item = s.match(/opensea\.io\/(?:item|assets)\/([^/?#]+)\/(0x[a-fA-F0-9]{40})/i);
  if (item) {
    return { kind: 'address', address: ethers.getAddress(item[2]), chainHint: item[1] };
  }
  const col = s.match(/opensea\.io\/collection\/([^/?#]+)/i);
  if (col) return { kind: 'opensea-slug', slug: decodeURIComponent(col[1]) };
  return { kind: 'unknown', raw: s };
}

/**
 * Rank ABI fragments so public-style mints beat owner/team helpers.
 * @param {object[]} abi
 * @returns {{ name: string, sig: string, selector: string, score: number }[]}
 */
export function rankMintFunctions(abi) {
  if (!Array.isArray(abi)) return [];
  const out = [];
  for (const frag of abi) {
    if (frag?.type !== 'function') continue;
    const name = String(frag.name || '');
    if (SKIP_FN.test(name) || !MINT_FN.test(name)) continue;
    let sig;
    try {
      const iface = new ethers.Interface([frag]);
      sig = iface.getFunction(name).format('sighash');
    } catch {
      continue;
    }
    const selector = ethers.id(sig).slice(0, 10);
    let score = 10;
    if (/public/i.test(name)) score += 20;
    if (name === 'claim') score += 15;
    if (name === 'mint' && (frag.inputs || []).length === 1) score += 12;
    if (name === 'mintTo') score += 8;
    if ((frag.stateMutability || '') === 'payable') score += 5;
    if (/safeMint/i.test(name)) score -= 8;
    out.push({ name, sig, selector, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

/**
 * Map a 4-byte selector to a known pattern id, if we have one.
 * @param {string} selector
 */
export function patternIdForSelector(selector) {
  return SELECTOR_MAP[String(selector || '').toLowerCase()] || null;
}

/**
 * @param {string} url
 * @param {number} [ms]
 */
async function fetchJson(url, ms = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Verified ABI from Robinhood Blockscout (not the generic api.blockscout.com host). */
export async function fetchVerifiedAbi(address) {
  const j = await fetchJson(`${BLOCKSCOUT}/api/v2/smart-contracts/${address}`);
  return Array.isArray(j?.abi) ? j.abi : null;
}

async function resolveOpenSeaSlug(slug) {
  const j = await fetchJson(`https://api.opensea.io/api/v2/collections/${encodeURIComponent(slug)}`);
  const contracts = j?.contracts || [];
  const rh = contracts.find((c) => /robinhood|hood/i.test(String(c.chain || '')));
  const pick = rh || contracts[0];
  if (pick?.address && /^0x[a-fA-F0-9]{40}$/.test(pick.address)) {
    return ethers.getAddress(pick.address);
  }
  return null;
}

/**
 * Walk recent token mints and return the selector that actually minted.
 * Team mints and public mints both show up; we keep the newest few unique.
 * @param {import('ethers').Provider} provider
 * @param {string} address
 */
export async function selectorsFromRecentMints(provider, address) {
  const found = [];
  const seen = new Set();
  const j = await fetchJson(
    `${BLOCKSCOUT}/api/v2/tokens/${address}/transfers?type=token_minting`,
  );
  const items = Array.isArray(j?.items) ? j.items.slice(0, 20) : [];
  for (const it of items) {
    const hash = it?.transaction_hash || it?.tx_hash;
    if (!hash || seen.has(hash)) continue;
    seen.add(hash);
    try {
      const tx = await provider.getTransaction(hash);
      if (!tx?.data || tx.data.length < 10) continue;
      const selector = tx.data.slice(0, 10).toLowerCase();
      found.push({
        selector,
        txHash: hash,
        to: tx.to ? ethers.getAddress(tx.to) : null,
      });
    } catch { /* skip a bad receipt */ }
  }
  return found;
}

/**
 * Identify a known mint pattern from a confirmed mint transaction.
 * @param {import('ethers').Provider} provider
 * @param {string} txHash
 */
export async function detectMintTx(provider, txHash) {
  const receipt = await provider.getTransactionReceipt(txHash);
  if (!receipt) return null;
  for (const lg of receipt.logs) {
    const t0 = (lg.topics[0] || '').toLowerCase();
    if (EVENT_TOPIC_MAP[t0]) return { patternId: EVENT_TOPIC_MAP[t0], via: 'event', contract: lg.address };
  }
  const tx = await provider.getTransaction(txHash);
  if (tx?.data && tx.data.length >= 10) {
    const sel = tx.data.slice(0, 10).toLowerCase();
    if (SELECTOR_MAP[sel]) {
      if (SELECTOR_MAP[sel] === 'seadrop') {
        try {
          const iface = new ethers.Interface(['function mintPublic(address,address,address,uint256) payable']);
          const [nftContract] = iface.decodeFunctionData('mintPublic', tx.data);
          return { patternId: 'seadrop', via: 'selector', contract: nftContract };
        } catch { /* fall through */ }
      }
      return { patternId: SELECTOR_MAP[sel], via: 'selector', contract: tx.to };
    }
  }
  return { patternId: null, via: 'unknown', contract: receipt.to };
}

async function probeThirdweb(provider, address) {
  try {
    const c = new ethers.Contract(address, [
      'function getActiveClaimConditionId() view returns (uint256)',
      'function getClaimConditionById(uint256) view returns ((uint256 startTimestamp, uint256 maxClaimableSupply, uint256 supplyClaimed, uint256 quantityLimitPerWallet, bytes32 merkleRoot, uint256 pricePerToken, address currency, string metadata))',
    ], provider);
    const id = await c.getActiveClaimConditionId();
    const cond = await c.getClaimConditionById(id);
    const gated = cond.merkleRoot && cond.merkleRoot !== ethers.ZeroHash;
    const start = Number(cond.startTimestamp);
    return {
      patternId: 'thirdweb-drop',
      method: 'claim',
      gated,
      publicOpensAt: start,
      siteOnly: gated,
      maxWallet: Number(cond.quantityLimitPerWallet),
      onchainPriceEth: ethers.formatEther(cond.pricePerToken),
      methodSig: 'claim(address,uint256,address,uint256,AllowlistProof,bytes)',
      methodUrl: explorerWriteUrl(address),
    };
  } catch {
    return null;
  }
}

const SEADROP_READ_ABI = [
  'function getPublicDrop(address) view returns (tuple(uint80 mintPrice, uint48 startTime, uint48 endTime, uint16 maxTotalMintableByWallet, uint16 feeBps, bool restrictFeeRecipients))',
];

/**
 * Live SeaDrop public-drop fields. This is what mintPublic pays — OpenSea UI can lag.
 * @param {import('ethers').Provider} provider
 * @param {string} nftAddress
 */
export async function readSeaDropPublicDrop(provider, nftAddress) {
  const sea = new ethers.Contract(SEADROP_ADDRESS, SEADROP_READ_ABI, provider);
  const pd = await sea.getPublicDrop(nftAddress);
  const start = Number(pd.startTime);
  const end = Number(pd.endTime);
  const mintPrice = BigInt(pd.mintPrice);
  return {
    mintPrice,
    mintPriceEth: ethers.formatEther(mintPrice),
    startTime: start,
    endTime: end,
    maxWallet: Number(pd.maxTotalMintableByWallet),
    feeBps: Number(pd.feeBps),
    restrictFeeRecipients: !!pd.restrictFeeRecipients,
    configured: start > 0 || end > 0 || mintPrice > 0n,
    method: 'mintPublic',
    methodSig: MINT_PUBLIC_SIG,
    methodSelector: MINT_PUBLIC_SELECTOR,
    methodUrl: explorerWriteUrl(SEADROP_ADDRESS),
    seaDrop: SEADROP_ADDRESS,
  };
}

/**
 * Human phase clock for wait-for-public polling and the UI.
 * @param {number} start
 * @param {number} end
 * @param {number} now
 */
function phaseFromWindow(start, end, now, extra = {}) {
  if (!start && !end) {
    return { open: false, siteOnly: true, detail: 'no public drop yet (team/allowlist only)', ...extra };
  }
  const openIso = start ? new Date(start * 1000).toISOString() : null;
  if (now < start) {
    return {
      open: false,
      siteOnly: false,
      detail: `public ${openIso} (in ${start - now}s)`,
      publicOpensAt: start,
      publicEndsAt: end || null,
      ...extra,
    };
  }
  if (end && now > end) {
    return {
      open: false,
      siteOnly: false,
      detail: `public drop ended ${new Date(end * 1000).toISOString()}`,
      publicOpensAt: start,
      publicEndsAt: end,
      ...extra,
    };
  }
  return {
    open: true,
    siteOnly: false,
    detail: 'PUBLIC OPEN',
    publicOpensAt: start || null,
    publicEndsAt: end || null,
    ...extra,
  };
}

async function probeSeaDrop(provider, address) {
  try {
    const nft = new ethers.Contract(address, [
      'function getMintStats(address) view returns (uint256,uint256,uint256)',
    ], provider);
    await nft.getMintStats.staticCall(ethers.ZeroAddress);
  } catch {
    return null;
  }
  try {
    const drop = await readSeaDropPublicDrop(provider, address);
    return {
      patternId: 'seadrop',
      method: 'mintPublic',
      gated: false,
      publicOpensAt: drop.startTime || null,
      publicEndsAt: drop.endTime || null,
      siteOnly: !drop.configured,
      seaDrop: SEADROP_ADDRESS,
      maxWallet: drop.maxWallet,
      onchainPriceEth: drop.mintPriceEth,
      methodSig: drop.methodSig,
      methodSelector: drop.methodSelector,
      methodUrl: drop.methodUrl,
    };
  } catch {
    // NFT looks like SeaDrop but public drop unreadable — still the right pattern.
    return {
      patternId: 'seadrop',
      method: 'mintPublic',
      gated: false,
      publicOpensAt: null,
      siteOnly: true,
      seaDrop: SEADROP_ADDRESS,
      methodSig: MINT_PUBLIC_SIG,
      methodSelector: MINT_PUBLIC_SELECTOR,
      methodUrl: explorerWriteUrl(SEADROP_ADDRESS),
    };
  }
}

/**
 * Is the public mint callable right now (not team/allowlist-only)?
 * @param {import('ethers').Provider} provider
 * @param {{ address: string, patternId?: string }} session
 */
export async function readPublicPhase(provider, session) {
  const address = session?.address;
  const patternId = session?.patternId;
  const now = Math.floor(Date.now() / 1000);
  if (!address) return { open: false, siteOnly: false, detail: 'no contract' };

  if (patternId === 'seadrop') {
    try {
      const drop = await readSeaDropPublicDrop(provider, address);
      const extra = {
        maxWallet: drop.maxWallet,
        onchainPriceEth: drop.mintPriceEth,
        methodUrl: drop.methodUrl,
        methodSig: drop.methodSig,
        methodSelector: drop.methodSelector,
      };
      if (!drop.configured) {
        return { open: false, siteOnly: true, detail: 'no public drop yet (team/allowlist only)', ...extra };
      }
      return phaseFromWindow(drop.startTime, drop.endTime, now, extra);
    } catch (e) {
      return { open: false, siteOnly: false, detail: e.shortMessage || e.message };
    }
  }

  if (patternId === 'thirdweb-drop') {
    try {
      const c = new ethers.Contract(address, [
        'function getActiveClaimConditionId() view returns (uint256)',
        'function getClaimConditionById(uint256) view returns ((uint256 startTimestamp, uint256 maxClaimableSupply, uint256 supplyClaimed, uint256 quantityLimitPerWallet, bytes32 merkleRoot, uint256 pricePerToken, address currency, string metadata))',
      ], provider);
      const id = await c.getActiveClaimConditionId();
      const cond = await c.getClaimConditionById(id);
      const gated = cond.merkleRoot && cond.merkleRoot !== ethers.ZeroHash;
      const start = Number(cond.startTimestamp);
      const extra = {
        maxWallet: Number(cond.quantityLimitPerWallet),
        onchainPriceEth: ethers.formatEther(cond.pricePerToken),
        methodUrl: explorerWriteUrl(address),
        methodSig: 'claim(address,uint256,address,uint256,AllowlistProof,bytes)',
      };
      if (gated) {
        return {
          open: false,
          siteOnly: true,
          detail: 'allowlist phase — mint on the official site, or wait for a public phase',
          publicOpensAt: start,
          ...extra,
        };
      }
      return phaseFromWindow(start, 0, now, extra);
    } catch (e) {
      return { open: false, siteOnly: false, detail: e.shortMessage || e.message };
    }
  }

  // Manual / mint(uint256): treat estimate success as "open" — caller does that at send time.
  return { open: true, siteOnly: false, detail: 'no phase clock (fire when you mint)' };
}

function applyFind(sessionish, extra) {
  const label = extra.patternId ? patternById(extra.patternId)?.label : extra.method;
  return { ...sessionish, ...extra, label: extra.label || label || extra.method || null };
}

/**
 * Full find: paste → address → pattern/method.
 * @param {import('ethers').Provider} provider
 * @param {{ address?: string, txHash?: string, input?: string }} p
 */
export async function findMintMethod(provider, p = {}) {
  const notes = [];
  let address = null;
  let txHash = p.txHash || null;

  if (p.address) {
    const pa = parseMintInput(p.address);
    if (pa.kind === 'address') address = pa.address;
    if (pa.kind === 'tx' && !txHash) txHash = pa.txHash;
  }

  if (p.input) {
    const parsed = parseMintInput(p.input);
    if (parsed.kind === 'tx') txHash = parsed.txHash;
    else if (parsed.kind === 'address') address = parsed.address;
    else if (parsed.kind === 'opensea-slug') {
      address = await resolveOpenSeaSlug(parsed.slug);
      if (!address) {
        return {
          error: 'OpenSea slug needs an API-visible contract. Paste the collection 0x address from the OpenSea page.',
          notes,
        };
      }
      notes.push('resolved OpenSea collection ' + parsed.slug);
    } else if (parsed.kind === 'unknown') {
      return { error: 'Paste an OpenSea URL, collection 0x address, or a mint tx hash.', notes };
    }
  }

  if (txHash) {
    const d = await detectMintTx(provider, txHash);
    if (d?.patternId) {
      return applyFind({
        address: d.contract || address,
        patternId: d.patternId,
        via: d.via,
        method: patternById(d.patternId)?.label,
        notes: [...notes, 'matched mint tx ' + txHash.slice(0, 10) + '…'],
      }, {});
    }
    notes.push('mint tx selector not in known patterns — probing contract');
  }

  if (!address || !/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return { error: 'Need a collection contract address (the OpenSea mint/collection 0x).', notes };
  }
  address = ethers.getAddress(address);

  const sea = await probeSeaDrop(provider, address);
  if (sea) {
    notes.push(sea.siteOnly
      ? 'SeaDrop collection — public drop not configured yet (typical after team mint)'
      : 'OpenSea SeaDrop mintPublic (call SeaDrop, not mintSeaDrop on the NFT)');
    return applyFind({ address, via: 'probe', notes }, sea);
  }

  const tw = await probeThirdweb(provider, address);
  if (tw) {
    notes.push(tw.gated
      ? 'thirdweb allowlist phase — site mint or wait for public condition'
      : 'thirdweb public claim()');
    return applyFind({ address, via: 'probe', notes }, tw);
  }

  const recent = await selectorsFromRecentMints(provider, address);
  for (const hit of recent) {
    const pid = patternIdForSelector(hit.selector);
    if (pid === 'seadrop' || (hit.to && hit.to.toLowerCase() === SEADROP_ADDRESS.toLowerCase())) {
      notes.push('recent mint went through SeaDrop ' + hit.selector);
      return applyFind({ address, via: 'recent-mint-tx', notes }, {
        patternId: 'seadrop', method: 'mintPublic', gated: false, siteOnly: false,
      });
    }
    if (pid) {
      notes.push('recent mint selector ' + hit.selector + ' → ' + pid);
      return applyFind({ address, via: 'recent-mint-tx', notes }, {
        patternId: pid, method: patternById(pid)?.label, gated: false, siteOnly: false,
      });
    }
  }

  const abi = await fetchVerifiedAbi(address);
  const ranked = rankMintFunctions(abi || []);
  if (ranked[0]) {
    const top = ranked[0];
    const pid = patternIdForSelector(top.selector);
    notes.push('verified ABI top mint: ' + top.sig);
    return applyFind({ address, via: 'verified-abi', notes, candidates: ranked.slice(0, 6) }, {
      patternId: pid || null,
      manualSig: pid ? null : top.sig,
      method: top.sig,
      gated: false,
      siteOnly: false,
    });
  }

  if (recent[0]) {
    notes.push('unknown selector ' + recent[0].selector + ' — paste that tx hash or the ABI signature');
    return {
      address,
      via: 'recent-mint-tx',
      selector: recent[0].selector,
      error: 'Saw mints on-chain but no known ABI. Paste that mint tx hash (best) or the function signature.',
      notes,
    };
  }

  return {
    address,
    error: 'Could not find a mint method. If the drop is site-only / unrevealed, wait until public or paste a mint tx from OpenSea.',
    notes,
  };
}

export { SEADROP_ADDRESS, NATIVE };
