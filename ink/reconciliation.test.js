import test from 'node:test';
import assert from 'node:assert/strict';
import {Wallet,Interface,id} from 'ethers';
import {decodeRaw,reconcileReceipt} from './reconcile.js';
test('verified ABI decoding and unknown contract rejection',async()=>{
 const w=Wallet.createRandom(),to='0x0000000000000000000000000000000000001234',abi=['function mint(uint256)'];
 const raw=await w.signTransaction({chainId:57073,type:2,to,nonce:0,gasLimit:100000n,maxFeePerGas:100000000n,maxPriorityFeePerGas:1000000n,data:new Interface(abi).encodeFunctionData('mint',[1])});
 assert.equal(decodeRaw(raw,{}),null);assert.equal(decodeRaw(raw,{[to]:abi}).method,'mint(uint256)');
});
test('confirmed NFT mint, reverted and pending receipts',()=>{
 const c={hash:'0x123'},r={status:'0x1',blockNumber:'0x10',gasUsed:'0x5208',effectiveGasPrice:'0x10',logs:[{topics:[id('Transfer(address,address,uint256)'),'0x'+'0'.repeat(64),'0x'+'1'.repeat(64),'0x'+'2'.repeat(64)]}]};
 assert.equal(reconcileReceipt(c,r,100,300).status,'mint_confirmed');
 assert.equal(reconcileReceipt(c,r,100,300).feeWei,'336000');
 assert.equal(reconcileReceipt(c,{...r,status:'0x0'},100,300).status,'reverted');
 assert.equal(reconcileReceipt(c,null,100).status,'pending');
});
