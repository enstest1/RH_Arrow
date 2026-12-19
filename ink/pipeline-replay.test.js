import test from 'node:test';
import assert from 'node:assert/strict';
import {Wallet,Interface,Transaction,id} from 'ethers';
import {performance} from 'node:perf_hooks';
import {decodeRaw,reconcileReceipt} from './reconcile.js';
import {scoreStrategy} from './mint-intelligence.js';
test('six stage dry-run replay, no network broadcast',async()=>{
 const wallet=Wallet.createRandom(),to='0x0000000000000000000000000000000000001234',abi=['function mint(uint256)'];
 const iface=new Interface(abi),outcomes=[];
 for(let i=0;i<20;i++){
  const started=performance.now();
  const raw=await wallet.signTransaction({chainId:57073,type:2,to,nonce:i,gasLimit:100000n,maxFeePerGas:100000000n,maxPriorityFeePerGas:1000000n,data:iface.encodeFunctionData('mint',[1])});
  const signedAt=performance.now();
  const fragment={payload_id:'synthetic-'+i,index:1,diff:{transactions:[raw]}};
  const candidate=decodeRaw(fragment.diff.transactions[0],{[to]:abi});
  assert.equal(candidate.method,'mint(uint256)');
  const detectedAt=performance.now();
  // Synthetic transport only. No RPC, no funds, no broadcast.
  const acknowledgement={hash:Transaction.from(raw).hash};
  assert.equal(acknowledgement.hash,candidate.hash);
  const receipt={status:'0x1',blockNumber:'0x10',gasUsed:'0x5208',effectiveGasPrice:'0x10',logs:[{topics:[id('Transfer(address,address,uint256)'),'0x'+'0'.repeat(64),'0x'+'1'.repeat(64),'0x'+'2'.repeat(64)]}]};
  const outcome=reconcileReceipt(candidate,receipt,detectedAt,performance.now());
  assert.equal(outcome.status,'mint_confirmed');
  outcomes.push({...outcome,signMs:signedAt-started,decodeMs:detectedAt-signedAt});
 }
 const score=scoreStrategy({attempts:outcomes.length,successes:outcomes.filter(x=>x.status==='mint_confirmed').length,totalGasEth:outcomes.reduce((a,x)=>a+Number(x.feeWei)/1e18,0),p95DetectionToInclusionMs:0});
 assert.equal(score.winRate,1);
 console.log(JSON.stringify({type:'synthetic_pipeline_replay',count:outcomes.length,score,liveBroadcast:false,meanSignMs:outcomes.reduce((a,x)=>a+x.signMs,0)/outcomes.length}));
});
