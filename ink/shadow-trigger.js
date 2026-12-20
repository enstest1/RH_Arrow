import {Agent,request} from 'node:https';
import {Interface,Wallet,getAddress} from 'ethers';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
const endpoint=new URL(process.env.INK_RPC_URL||'https://rpc-gel.inkonchain.com');
if(endpoint.protocol!=='https:')throw Error('HTTPS RPC required');
const agent=new Agent({keepAlive:true,maxSockets:8,maxFreeSockets:8});
let seq=0;
async function rpc(method,params=[]){
 const id=++seq,body=JSON.stringify({jsonrpc:'2.0',id,method,params});
 return new Promise((resolve,reject)=>{
 const req=request(endpoint,{method:'POST',agent,headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
 let raw='';res.setEncoding('utf8');res.on('data',x=>{raw+=x;if(raw.length>1048576)req.destroy(Error('response too large'));});
 res.on('error',reject);res.on('end',()=>{try{const j=JSON.parse(raw);if(res.statusCode!==200||j.error||j.id!==id||!('result' in j))throw Error('RPC response rejected');resolve(j.result);}catch(e){reject(e);}});
 });const timer=setTimeout(()=>req.destroy(Error('RPC timeout')),3000);req.on('close',()=>clearTimeout(timer));req.on('error',reject);req.end(body);
 });
}
const configs=JSON.parse(process.env.INK_SHADOW_TARGETS||'[]');
const wallet=Wallet.createRandom();
const targets=configs.map(c=>{
 const iface=new Interface(c.abi),state=iface.getFunction(c.stateMethod),mint=iface.getFunction(c.mintMethod);
 if(!['view','pure'].includes(state.stateMutability)||state.outputs.length!==1||state.outputs[0].type!=='bool')throw Error('invalid state ABI');
 if(!['payable','nonpayable'].includes(mint.stateMutability))throw Error('invalid mint ABI');
 return {...c,contract:getAddress(c.contract),iface,stateData:iface.encodeFunctionData(state,c.stateArgs||[]),mintData:iface.encodeFunctionData(mint,c.mintArgs||[]),previous:null};
});
const log=(type,payload)=>console.log(JSON.stringify({type,...payload}));
if(BigInt(await rpc('eth_chainId'))!==57073n)throw Error('wrong chain');
for(const t of targets)if(await rpc('eth_getCode',[t.contract,'latest'])==='0x')throw Error('target has no code');
for(const t of targets){
 const tx={chainId:57073,type:2,to:t.contract,data:t.mintData,value:BigInt(t.valueWei||0),nonce:0,gasLimit:BigInt(t.gasLimit||200000),maxFeePerGas:BigInt(t.maxFeePerGas||100000000),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas||1000000)};
 const start=performance.now();t.prepared=await wallet.signTransaction(tx);log('shadow_prepared',{contract:t.contract,prepareMs:performance.now()-start});
}
log('shadow_trigger_started',{targets:targets.length,mode:'offline signing only'});
let lastProbe=0;
while(true){
 if(Date.now()-lastProbe>30000){lastProbe=Date.now();try{const start=performance.now();await rpc('eth_blockNumber');log('shadow_rpc_probe',{ms:performance.now()-start});}catch{log('shadow_rpc_probe_error',{});}}
 await Promise.allSettled(targets.map(async t=>{
 try{const start=performance.now();const raw=await rpc('eth_call',[{to:t.contract,data:t.stateData},'latest']);const open=t.iface.decodeFunctionResult(t.stateMethod,raw)[0]===true;const detected=performance.now();
 if(open&&t.previous!==true){const baseline=t.previous===null;const tx={chainId:57073,type:2,to:t.contract,data:t.mintData,value:BigInt(t.valueWei||0),nonce:0,gasLimit:BigInt(t.gasLimit||200000),maxFeePerGas:BigInt(t.maxFeePerGas||100000000),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas||1000000)};if(!t.prepared)throw Error('missing prepared transaction');log('shadow_mint_signal',{contract:t.contract,baseline,rpcMs:detected-start,preparedLookupMs:performance.now()-detected,broadcast:false});}
 t.previous=open;
 }catch(e){log('shadow_trigger_error',{contract:t.contract,error:e.code||'read_failed'});}
 }));
 await sleep(500);
}
