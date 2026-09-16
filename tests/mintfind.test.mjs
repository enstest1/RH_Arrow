/**
 * mintfind unit tests — parse/rank only (no RPC).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMintInput,
  rankMintFunctions,
  patternIdForSelector,
} from '../src/mintfind.js';
import { explorerWriteUrl, MINT_PUBLIC_SELECTOR, SEADROP_ADDRESS } from '../src/patterns.js';

test('explorerWriteUrl points at SeaDrop write-contract tab', () => {
  const u = explorerWriteUrl(SEADROP_ADDRESS);
  assert.ok(u.includes(SEADROP_ADDRESS));
  assert.ok(u.includes('write_contract'));
  assert.equal(MINT_PUBLIC_SELECTOR, '0x161ac21f');
});

test('parseMintInput accepts collection CA', () => {
  const p = parseMintInput('0xA5be0eEb82a013Dc7867B9e020c36A69DA666666');
  assert.equal(p.kind, 'address');
  assert.equal(p.address, '0xA5be0eEb82a013Dc7867B9e020c36A69DA666666');
});

test('parseMintInput accepts mint tx hash', () => {
  const h = '0x' + 'ab'.repeat(32);
  const p = parseMintInput(h);
  assert.equal(p.kind, 'tx');
  assert.equal(p.txHash, h);
});

test('parseMintInput reads OpenSea item URL contract', () => {
  const p = parseMintInput('https://opensea.io/item/robinhood/0x0130adFd81393Dcb5F510469635413bAE1Cd6402/1');
  assert.equal(p.kind, 'address');
  assert.equal(p.address.toLowerCase(), '0x0130adfd81393dcb5f510469635413bae1cd6402');
});

test('parseMintInput reads OpenSea collection slug', () => {
  const p = parseMintInput('https://opensea.io/collection/script-kiddies?foo=1');
  assert.equal(p.kind, 'opensea-slug');
  assert.equal(p.slug, 'script-kiddies');
});

test('rankMintFunctions prefers public mint over mintSeaDrop/owner', () => {
  const ranked = rankMintFunctions([
    { type: 'function', name: 'mintSeaDrop', inputs: [{ type: 'address' }, { type: 'uint256' }], stateMutability: 'nonpayable' },
    { type: 'function', name: 'ownerMint', inputs: [{ type: 'address' }, { type: 'uint256' }], stateMutability: 'nonpayable' },
    { type: 'function', name: 'mint', inputs: [{ name: 'qty', type: 'uint256' }], stateMutability: 'payable' },
  ]);
  assert.equal(ranked[0].name, 'mint');
  assert.ok(!ranked.some((r) => r.name === 'mintSeaDrop'));
});

test('mint(uint256) selector maps to mint-uint256 pattern', () => {
  assert.equal(patternIdForSelector('0xa0712d68'), 'mint-uint256');
});
