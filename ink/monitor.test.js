import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('monitor never imports a wallet or private key',()=>{
 const src=fs.readFileSync(new URL('./monitor.js',import.meta.url),'utf8');
 assert.doesNotMatch(src,/PRIVATE_KEY|sendTransaction|Wallet\(/);
 assert.match(src,/eth_subscribe/);
 assert.match(src,/ws_stale/);
});
