// Detect which mint pattern a contract uses.
// Prefer findMintMethod (OpenSea URL / CA / recent mints). These wrappers stay
// for tests and the optional "paste a mint tx" path.
import { detectMintTx, findMintMethod, fetchVerifiedAbi } from './mintfind.js';

export async function detectFromTx(provider, txHash) {
  return detectMintTx(provider, txHash);
}

export async function detectFromContract(provider, address) {
  const found = await findMintMethod(provider, { address });
  if (found?.patternId) return { patternId: found.patternId, via: found.via || 'probe' };
  return { patternId: null, via: 'unknown' };
}

/** @deprecated use fetchVerifiedAbi — old host was wrong for chain 4663. */
export async function tryFetchVerifiedAbi(address, _chainId = 4663) {
  return fetchVerifiedAbi(address);
}
