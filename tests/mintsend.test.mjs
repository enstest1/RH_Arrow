/**
 * mintsend unit tests — no live RPC, no broadcast.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isRpcBlip,
  fallbackGasLimit,
  waitPollMs,
  estimateGasWithFallback,
  FALLBACK_GAS_SEADROP,
  msUntilOpen,
  chainSkewMs,
  msUntilChainOpen,
} from '../src/mintsend.js';

test('rpc_timeout is a blip, execution revert is not', () => {
  assert.equal(isRpcBlip(new Error('rpc_timeout')), true);
  const revert = new Error('execution reverted');
  revert.shortMessage = 'execution reverted';
  assert.equal(isRpcBlip(revert), false);
});

test('fallback gas uses SeaDrop pad', () => {
  const prev = process.env.GAS_LIMIT;
  delete process.env.GAS_LIMIT;
  assert.equal(fallbackGasLimit('seadrop'), FALLBACK_GAS_SEADROP);
  process.env.GAS_LIMIT = '222222';
  assert.equal(fallbackGasLimit('seadrop'), 222222n);
  if (prev == null) delete process.env.GAS_LIMIT;
  else process.env.GAS_LIMIT = prev;
});

test('wait poll is idle until the last minutes', () => {
  const now = 1_000_000;
  assert.equal(waitPollMs(now + 40_000, now), 10 * 60 * 1000);
  assert.equal(waitPollMs(now + 800, now), 2 * 60 * 1000);
  assert.equal(waitPollMs(now + 180, now), 15_000);
  assert.equal(waitPollMs(now + 20, now), 400);
  assert.ok(waitPollMs(now + 1, now) <= 120);
});

test('msUntilOpen is clock math, not an RPC', () => {
  assert.equal(msUntilOpen(100, 100_000), 0);
  assert.ok(msUntilOpen(100, 99_000) > 0);
});

test('chain skew: slow PC fires earlier on local clock', () => {
  // Chain is 2s ahead (PC slow). Open at unix 100; local now is 98_000ms.
  assert.equal(chainSkewMs(100, 98_000), 2000);
  assert.equal(msUntilChainOpen(100, 2000, 98_000), 0);
});

test('chain skew: fast PC waits extra so we do not send early', () => {
  // PC is 2s ahead of chain. Local now already at startTime; chain is not.
  assert.equal(chainSkewMs(98, 100_000), -2000);
  assert.equal(msUntilChainOpen(100, -2000, 100_000), 2000);
  assert.ok(msUntilChainOpen(100, -2000, 100_000) > 0);
});

test('estimateGas timeout falls back instead of throwing', async () => {
  const provider = {
    estimateGas: async () => { throw new Error('rpc_timeout'); },
  };
  const logs = [];
  const r = await estimateGasWithFallback(provider, { to: '0x1' }, {
    log: (m) => logs.push(m),
    patternId: 'seadrop',
    attempts: 2,
  });
  assert.equal(r.via, 'fallback');
  assert.equal(r.gasLimit, FALLBACK_GAS_SEADROP);
  assert.ok(logs.some((m) => String(m).includes('fallback')));
});

test('estimateGas real revert still throws', async () => {
  const provider = {
    estimateGas: async () => {
      const e = new Error('execution reverted: AllowList');
      e.shortMessage = 'execution reverted: AllowList';
      throw e;
    },
  };
  await assert.rejects(
    () => estimateGasWithFallback(provider, { to: '0x1' }, { log: () => {}, attempts: 2 }),
    /AllowList/,
  );
});
