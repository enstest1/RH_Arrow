import https from 'node:https';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
const endpoints=(process.env.INK_RPC_ENDPOINTS||'https://rpc-gel.inkonchain.com,https://rpc-qnd.inkonchain.com').split(',').map(s=>s.trim()).filter(Boolean);
const region=process.env.PROBE_REGION||'unknown';
const rounds=Math.min(300,Math.max(5,Number(process.env.PROBE_ROUNDS||40)));
const interval=Math.max(1000,Number(process.env.PROBE_INTERVAL_MS||30000));
const agent=new https.Agent({keepAlive:true,maxSockets:1,maxCachedSessions:0});
function probe(url,mode,method='eth_blockNumber'){
 return new Promise((resolve)=>{
  const u=new URL(url);const started=performance.now();let firstByte=null,connected=null;
  const body=JSON.stringify({jsonrpc:'2.0',id:1,method,params:[]});
  const req=https.request(u,{method:'POST',agent:mode==='warm'?agent:false,timeout:5000,headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
   firstByte=performance.now();let data='';res.on('data',c=>data+=c);res.on('end',()=>{try{const j=JSON.parse(data);if(j.error||!j.result)throw Error(j.error?.message||'invalid response');resolve({ok:true,ms:performance.now()-started,firstByteMs:firstByte-started,block:j.result,reused:req.reusedSocket,connectedMs:connected===null?null:connected-started});}catch(e){resolve({ok:false,error:e.message});}});
  });req.on('socket',s=>{if(s.connecting)s.once('secureConnect',()=>connected=performance.now());});req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',e=>resolve({ok:false,error:e.message}));req.end(body);
 });
}
function percentile(a,p){const v=[...a].sort((a,b)=>a-b);return v[Math.min(v.length-1,Math.ceil(v.length*p)-1)]??null;}
async function run(){
 const results=[];
 for(const url of endpoints){const host=new URL(url).hostname;for(let i=0;i<rounds;i++){
  const modes=i%2===0?['warm','cold']:['cold','warm'];
  for(const mode of modes){const r=await probe(url,mode);results.push({host,mode,...r});}
 }}
 for(const url of endpoints){const host=new URL(url).hostname;for(const mode of ['warm','cold']){
 const s=results.filter(r=>r.host===host&&r.mode===mode);const good=s.filter(r=>r.ok);const vals=good.map(r=>r.ms);
 console.log(JSON.stringify({type:'geo_rpc_probe',at:new Date().toISOString(),region,host,mode,rounds:s.length,success:good.length,failures:s.length-good.length,p50:percentile(vals,.5),p95:percentile(vals,.95),p99:percentile(vals,.99),reused:good.filter(r=>r.reused).length,blocks:[...new Set(good.map(r=>r.block))].slice(-3)}));
 }}
}
while(true){try{await run()}catch(e){console.error('geo_probe_failed',e.message)}await sleep(interval);}
