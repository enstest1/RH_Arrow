import {keccak256} from 'ethers';
import {ingestTransactions} from './live-reconciliation.js';
import {record} from './telemetry.js';
import {WebSocket} from 'ws';
import {performance} from 'node:perf_hooks';
const endpoint=process.env.INK_SUBBLOCKS_URL||'wss://subblocks.inkonchain.com/ws';
const emit=(type,extra={})=>record(type,extra,'ink-subblocks');
let running=true;
export function runSubblocks(){
 let retry=1000,prev=null,last=0,connectionId=0;
 function open(){
  if(!running)return;
  const id=++connectionId;
  const started=performance.now();
  const ws=new WebSocket(endpoint,{handshakeTimeout:7000,maxPayload:16*1024*1024});
  let watchdog;
  ws.on('open',()=>{
   retry=1000;last=Date.now();
   emit('subblocks_connected',{connectionId:id,handshakeMs:Math.round(performance.now()-started)});
   watchdog=setInterval(()=>{const idle=Date.now()-last;if(idle>15000){emit('subblocks_stale',{connectionId:id,idleMs:idle});ws.terminate();}else ws.ping();},5000);
  });
  ws.on('message',raw=>{
   last=Date.now();
   try{
    const msg=JSON.parse(raw.toString());
    const p=msg.payload??msg;
    const payloadId=p.payload_id??null,index=p.index??null;
    const diff=p.diff??null;
    const bytes=raw.length;
    if(payloadId===null||index===null){emit('subblocks_unknown_message',{connectionId:id,bytes,keys:Object.keys(p).slice(0,12)});return;}
    const reset=prev&&prev.payloadId!==payloadId;
    const gap=prev&&!reset&&Number(index)>Number(prev.index)+1;
    if(gap)emit('subblocks_gap',{payloadId,previousIndex:prev.index,index});
    const base=p.base??null;
    emit('subblocks_fragment',{connectionId:id,payloadId,index,bytes,interArrivalMs:prev?Date.now()-prev.at:null,newPayload:Boolean(reset),gap:Boolean(gap),hasBase:Boolean(base),diffKeys:diff&&typeof diff==='object'?Object.keys(diff).slice(0,24):[],txCount:Array.isArray(diff?.transactions)?diff.transactions.length:null});
    const observedAt=Date.now();
    for(const rawTx of (Array.isArray(diff?.transactions)?diff.transactions:[])){
     if(typeof rawTx!=='string'||!/^0x(?:[0-9a-fA-F]{2})+$/.test(rawTx))continue;
     try{emit('subblock_tx_observed',{hash:keccak256(rawTx),payloadId,index,observedAt});}catch{}
    }
    ingestTransactions(diff?.transactions,payloadId,index);
    prev={payloadId,index,at:Date.now()};
   }catch(e){emit('subblocks_decode_error',{connectionId:id,error:String(e.message),bytes:raw.length});}
  });
  ws.on('pong',()=>{last=Date.now();emit('subblocks_pong',{connectionId:id});});
  ws.on('error',e=>emit('subblocks_socket_error',{connectionId:id,error:String(e.message)}));
  ws.on('close',code=>{
   clearInterval(watchdog);
   emit('subblocks_disconnected',{connectionId:id,code,retryMs:retry});
   if(running){setTimeout(open,retry+Math.floor(Math.random()*250));retry=Math.min(retry*2,30000);}
  });
 }
 process.once('SIGTERM',()=>{running=false;emit('subblocks_shutdown');});
 open();
}
