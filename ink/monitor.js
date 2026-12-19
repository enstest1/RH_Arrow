import {startReconciliation} from './live-reconciliation.js';
import {record,initStore} from './telemetry.js';
import {runSubblocks} from './subblocks.js';
import {startMetrics,count,gauge} from './metrics.js';
import {WebSocket} from 'ws';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
const rpc=process.env.INK_RPC_URL||'https://rpc-gel.inkonchain.com';
const wss=process.env.INK_WSS_URL||'';
const interval=Math.max(1000,Number(process.env.MONITOR_INTERVAL_MS||5000));
const contract=(process.env.INK_NFT_CONTRACT||'').toLowerCase();
let seq=0,head=null,wsHead=null,connected=false,lastMessage=0;
const log=(type,data={})=>record(type,{seq:++seq,...data});
async function request(method,params=[]){
 const start=performance.now(),ctrl=new AbortController();
 const timeout=setTimeout(()=>ctrl.abort(),4000);
 try{const r=await fetch(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:seq+1,method,params}),signal:ctrl.signal});
 const body=await r.json();if(!r.ok||body.error)throw Error(body.error?.message||String(r.status));
 return {result:body.result,latencyMs:Math.round((performance.now()-start)*100)/100};
 }finally{clearTimeout(timeout);}
}
async function poll(){
 try{
 const [chain,block,fee]=await Promise.all([request('eth_chainId'),request('eth_getBlockByNumber',['latest',false]),request('eth_gasPrice')]);
 if(chain.result!=='0xdef1')throw Error('unexpected chain '+chain.result);
 const b=block.result;
 if(!b)throw Error('empty block');
 const number=Number(BigInt(b.number));
 const timestamp=Number(BigInt(b.timestamp))*1000;
 const gap=head===null?0:number-head;
 if(gap>1)log('block_gap',{previous:head,current:number,gap});
 head=number;
 log('rpc_sample',{rpcHost:new URL(rpc).hostname,chainId:57073,block:number,blockTimestamp:b.timestamp,blockAgeMs:Date.now()-timestamp,txCount:b.transactions?.length??null,gasUsed:b.gasUsed,gasLimit:b.gasLimit,baseFeePerGas:b.baseFeePerGas??null,gasPriceWei:fee.result,latencyMs:{chain:chain.latencyMs,block:block.latencyMs,gas:fee.latencyMs},wsConnected:connected,wsHead,wsIdleMs:connected?Date.now()-lastMessage:null});
 if(contract){
 const [code,balance]=await Promise.all([request('eth_getCode',[contract,'latest']),request('eth_getBalance',[contract,'latest'])]);
 log('contract_sample',{contract,hasCode:code.result!=='0x',balanceWei:balance.result,latencyMs:{code:code.latencyMs,balance:balance.latencyMs}});
 }
 }catch(e){log('rpc_error',{error:String(e.message)});}
}
function connect(){
 if(!wss){log('ws_unconfigured');return;}
 let backoff=1000,alive=true;
 const open=()=>{
  if(!alive)return;
  const ws=new WebSocket(wss,{handshakeTimeout:5000});
  let pingTimer;
  ws.on('open',()=>{connected=true;lastMessage=Date.now();backoff=1000;log('ws_open');ws.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_subscribe',params:['newHeads']}));pingTimer=setInterval(()=>{if(Date.now()-lastMessage>30000){log('ws_stale');ws.terminate();return;}ws.ping();},10000);});
  ws.on('message',raw=>{lastMessage=Date.now();try{const m=JSON.parse(raw);if(m.error)log('ws_error',{error:m.error.message});if(m.params?.result?.number){const n=Number(BigInt(m.params.result.number));if(wsHead!==null&&n>wsHead+1)log('ws_gap',{previous:wsHead,current:n});wsHead=n;log('ws_head',{block:n,hash:m.params.result.hash});}else if(m.result)log('ws_subscription',{id:m.result});}catch(e){log('ws_parse_error',{error:String(e.message)});}});
  ws.on('pong',()=>{lastMessage=Date.now();log('ws_pong');});
  ws.on('error',e=>log('ws_socket_error',{error:String(e.message)}));
  ws.on('close',(code)=>{connected=false;clearInterval(pingTimer);log('ws_closed',{code,backoffMs:backoff});if(alive){setTimeout(open,backoff);backoff=Math.min(backoff*2,30000);}});
 };
 open();
 process.once('SIGTERM',()=>{alive=false;log('shutdown');process.exit(0);});
}
log('startup',{rpcHost:new URL(rpc).hostname,wssConfigured:Boolean(wss),contract:contract||null,interval});
await initStore();
connect();
runSubblocks();
startReconciliation();
startMetrics();
while(true){await poll();await sleep(interval);}
