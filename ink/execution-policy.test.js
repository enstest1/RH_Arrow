import test from 'node:test';
import assert from 'node:assert/strict';
import {validateExecution,readMintOpen} from './execution-policy.js';
import {Interface} from 'ethers';
const to='0x0000000000000000000000000000000000001234',data='0x12345678';
const tx={to,data,chainId:57073,value:0n,gasLimit:21000n,maxFeePerGas:100000000n,l1FeeCapWei:1000n};
const p={enabled:true,emergencyStop:false,contracts:[to],selectors:[data],maxTransactionWei:500000000000000n,maxDailyWei:1000000000000000n};
test('fail closed policy',()=>{assert.equal(validateExecution(tx,p),2100000001000n);for(const q of [{enabled:false},{emergencyStop:true},{contracts:[]},{selectors:[]},{maxTransactionWei:1n},{maxDailyWei:1n}])assert.throws(()=>validateExecution(tx,{...p,...q}));assert.throws(()=>validateExecution({...tx,chainId:1},p));assert.throws(()=>validateExecution(tx,p,p.maxDailyWei));});
test('read-only mint state',async()=>{const abi=['function mintOpen() view returns (bool)'];const i=new Interface(abi);const provider={call:async()=>i.encodeFunctionResult('mintOpen',[true])};assert.equal(await readMintOpen(provider,{abi,method:'mintOpen',contract:to,openValue:true}),true);});

test('L1 fee allowance mandatory',()=>{assert.throws(()=>validateExecution({...tx,l1FeeCapWei:undefined},p));assert.throws(()=>validateExecution({...tx,l1FeeCapWei:p.maxTransactionWei},p));});
