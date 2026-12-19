import test from 'node:test';
import assert from 'node:assert/strict';
import {validateMint,preflight,broadcastMint,connectInk} from './ink-nft.js';
import {benchmark,summarize} from './benchmark.js';
test('mint requires explicit contract and calldata',()=>{
 assert.throws(()=>validateMint({contract:'bad',data:'0x12345678'}));
 assert.throws(()=>validateMint({contract:'0x0000000000000000000000000000000000000001',data:'0x'}));
 assert.equal(validateMint({contract:'0x0000000000000000000000000000000000000001',data:'0x12345678'}).value,0n);
});
test('wrong network is rejected',async()=>{
 await assert.rejects(connectInk('mock',class {async getNetwork(){return {chainId:1n}}}),/not Ink/);
});
test('preflight enforces cap and simulates',async()=>{
 let called=false;
 const p={estimateGas:async()=>100000n,getFeeData:async()=>({maxFeePerGas:1000000000n,maxPriorityFeePerGas:10000000n}),call:async()=>{called=true}};
 const fee=await preflight(p,{value:0n},{maxTotalEth:'0.001'});
 assert.equal(fee.gasLimit,120000n);assert.equal(called,true);
 await assert.rejects(preflight(p,{value:1000000000000000000n},{maxTotalEth:'0.001'}),/cap/);
});
test('broadcast requires explicit live approval',async()=>{
 await assert.rejects(broadcastMint({}, {value:0n},{gasLimit:1n,maxFeePerGas:1n}),/disabled/);
});
test('quantiles',()=>{assert.equal(summarize([1,2,3,4,5]).p95,5)});
test('RPC benchmark validates Ink chain',async()=>{
 const f=async()=>({ok:true,json:async()=>({result:'0xdef1'})});
 const r=await benchmark('https://example.org',{count:3,fetcher:f});
 assert.equal(r.count,3);assert.equal(r.errors,0);
});
