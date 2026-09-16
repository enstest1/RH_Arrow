/**
 * Sequencer clock — header parse + in-memory skew. No live WSS.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  unixFromHeadField,
  parseNewHeadsMessage,
  applySequencerHead,
  lastChainSkew,
  chainSkewMs,
  msUntilChainOpen,
} from '../src/chainclock.js';

test('unixFromHeadField reads hex timestamps from newHeads', () => {
  assert.equal(unixFromHeadField('0x68c7d4b4'), 0x68c7d4b4);
  assert.equal(unixFromHeadField(100), 100);
});

test('parseNewHeadsMessage ignores subscribe acks', () => {
  assert.equal(parseNewHeadsMessage('{"jsonrpc":"2.0","id":2,"result":"0xabc"}'), null);
  const head = parseNewHeadsMessage(JSON.stringify({
    jsonrpc: '2.0',
    method: 'eth_subscription',
    params: { subscription: '0x1', result: { number: '0x10', timestamp: '0x64' } },
  }));
  assert.equal(unixFromHeadField(head.timestamp), 100);
  assert.equal(unixFromHeadField(head.number), 16);
});

test('applySequencerHead updates skew and ignores older blocks', () => {
  lastChainSkew.at = 0;
  lastChainSkew.skewMs = 0;
  lastChainSkew.chainTs = 0;
  lastChainSkew.blockNumber = 0;
  lastChainSkew.source = '';
  applySequencerHead({ timestamp: 100, number: 50 }, { nowMs: 98_000, source: 'wss' });
  assert.equal(lastChainSkew.chainTs, 100);
  assert.equal(lastChainSkew.blockNumber, 50);
  assert.equal(lastChainSkew.source, 'wss');
  assert.equal(lastChainSkew.skewMs, 2000);
  applySequencerHead({ timestamp: 90, number: 49 }, { nowMs: 98_000, source: 'wss' });
  assert.equal(lastChainSkew.chainTs, 100);
  assert.equal(lastChainSkew.blockNumber, 50);
});

test('waiting on observed open block is not how fire time is computed', () => {
  // PC slow by 2s: fire immediately on local 98s when start is unix 100.
  assert.equal(chainSkewMs(100, 98_000), 2000);
  assert.equal(msUntilChainOpen(100, 2000, 98_000), 0);
});
