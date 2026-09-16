/**
 * mintretry decision tests — no live RPC.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRetryMint, receiptOk, MAX_LIVE_BROADCASTS } from '../src/mintretry.js';

test('success and sold-out and wallet cap do not retry', () => {
  assert.equal(shouldRetryMint({ confirmed: true, attempt: 1 }).retry, false);
  assert.equal(shouldRetryMint({
    attempt: 1, youMinted: 0, maxWallet: 1, totalSupply: 4000, maxSupply: 4000, statsFailed: false,
  }).reason, 'sold_out');
  assert.equal(shouldRetryMint({
    attempt: 1, youMinted: 1, maxWallet: 1, totalSupply: 10, maxSupply: 4000, statsFailed: false,
  }).reason, 'wallet_capped');
  assert.equal(shouldRetryMint({
    attempt: 1, youMinted: 0, maxWallet: 1, publicEnded: true, statsFailed: false,
  }).reason, 'ended');
});

test('early revert with supply left retries until max broadcasts', () => {
  const d = shouldRetryMint({
    attempt: 1, youMinted: 0, maxWallet: 1, totalSupply: 12, maxSupply: 4000, statsFailed: false,
  });
  assert.equal(d.retry, true);
  assert.equal(d.reason, 'still_mintable');
  assert.equal(shouldRetryMint({
    attempt: MAX_LIVE_BROADCASTS, youMinted: 0, maxWallet: 1, totalSupply: 12, maxSupply: 4000, statsFailed: false,
  }).retry, false);
});

test('receiptOk is numeric status 1', () => {
  assert.equal(receiptOk({ status: 1 }), true);
  assert.equal(receiptOk({ status: 0 }), false);
  assert.equal(receiptOk(null), false);
});
