import {JsonRpcProvider,Interface,Wallet,getAddress} from 'ethers';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
const provider=new JsonRpcProvider(process.env.INK_RPC_URL||'https://rpc-gel.inkonchain.com',57073,{staticNetwork:true});
const configs=JSON.parse(process.env.INK_SHADOW_TARGETS||'[]');
const wallet=Wallet.createRandom();
const targets=configs.map(c=>{
 const iface=new Interface(c.abi),state=iface.getFunction(c.stateMethod),mint=iface.getFunction(c.mintMethod);
 if(!['view','pure'].includes(state.stateMutability)||state.outputs.length!==1||state.outputs[0].type!=='bool')throw Error('invalid state ABI');
 if(!['payable','nonpayable'].includes(mint.stateMutability))throw Error('invalid mint ABI');
 return {...c,contract:getAddress(c.contract),iface,stateData:iface.encodeFunctionData(state,c.stateArgs||[]),mintData:iface.encodeFunctionData(mint,c.mintArgs||[]),previous:null};
});
const log=(type,payload)=>console.log(JSON.stringify({type,...payload}));
if(BigInt(await provider.send('eth_chainId',[]))!==57073n)throw Error('wrong chain');
for(const t of targets)if(await provider.getCode(t.contract)==='0x')throw Error('target has no code');
for(const t of targets){
 const tx={chainId:57073,type:2,to:t.contract,data:t.mintData,value:BigInt(t.valueWei||0),nonce:0,gasLimit:BigInt(t.gasLimit||200000),maxFeePerGas:BigInt(t.maxFeePerGas||100000000),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas||1000000)};
 const start=performance.now();t.prepared=await wallet.signTransaction(tx);log('shadow_prepared',{contract:t.contract,prepareMs:performance.now()-start});
}
log('shadow_trigger_started',{targets:targets.length,mode:'offline signing only'});
while(true){
 await Promise.allSettled(targets.map(async t=>{
 try{const start=performance.now();const raw=await provider.call({to:t.contract,data:t.stateData});const open=t.iface.decodeFunctionResult(t.stateMethod,raw)[0]===true;const detected=performance.now();
 if(open&&t.previous!==true){const baseline=t.previous===null;const tx={chainId:57073,type:2,to:t.contract,data:t.mintData,value:BigInt(t.valueWei||0),nonce:0,gasLimit:BigInt(t.gasLimit||200000),maxFeePerGas:BigInt(t.maxFeePerGas||100000000),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas||1000000)};if(!t.prepared)throw Error('missing prepared transaction');log('shadow_mint_signal',{contract:t.contract,baseline,rpcMs:detected-start,preparedLookupMs:performance.now()-detected,broadcast:false});}
 t.previous=open;
 }catch(e){log('shadow_trigger_error',{contract:t.contract,error:e.code||'read_failed'});}
 }));
 await sleep(500);
}
