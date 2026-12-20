import {Transaction,keccak256} from 'ethers';
import {decodeRaw,reconcileReceipt} from './reconcile.js';
import {record} from './telemetry.js';
const registry=JSON.parse(process.env.INK_VERIFIED_ABIS||'{}');
const pending=new Map(),seen=new Map();
const rpc=process.env.INK_RPC_URL||'https://rpc-gel.inkonchain.com';
let busy=false;
export function ingestTransactions(txs,payloadId,index){
 for(const raw of txs||[]){
  if(typeof raw!=='string'||!raw.startsWith('0x'))continue;
  try{
   const hash=keccak256(raw);if(seen.has(hash)||pending.has(hash))continue;
   const candidate=decodeRaw(raw,registry);if(!candidate)continue;
   if(pending.size>=1000){record('reconciliation_overflow');break;}
   pending.set(hash,{candidate,observedAt:Date.now(),payloadId,index});
   record('mint_candidate',{...candidate,payloadId,index});
  }catch{}
 }
}
async function request(method,params){
 const r=await fetch(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(5000)});
 const j=await r.json();if(!r.ok||j.error)throw Error('rpc failed');return j.result;
}
export async function reconcilePending(){
 if(busy)return;busy=true;
 try{for(const [hash,p] of [...pending].slice(0,10)){
  try{
   const receipt=await request('eth_getTransactionReceipt',[hash]);
   if(receipt){const block=await request('eth_getBlockByNumber',[receipt.blockNumber,false]);if(block?.hash!==receipt.blockHash||!block.transactions.includes(hash))continue;
    record('mint_outcome',{...reconcileReceipt(p.candidate,receipt,p.observedAt),contract:p.candidate.to,method:p.candidate.method,payloadId:p.payloadId,index:p.index,confirmation:'sealed_not_finalized'});
    pending.delete(hash);seen.set(hash,Date.now());
   }else if(Date.now()-p.observedAt>120000){record('mint_unresolved',{hash});pending.delete(hash);seen.set(hash,Date.now());}
  }catch{record('reconciliation_rpc_error');}
 }for(const [h,t] of seen)if(Date.now()-t>600000)seen.delete(h);
 }finally{busy=false;}
}
export function startReconciliation(){setInterval(()=>void reconcilePending(),2000).unref();record('reconciliation_started',{registeredContracts:Object.keys(registry).length});}
