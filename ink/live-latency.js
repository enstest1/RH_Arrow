import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
const urls=process.argv.slice(2).filter(x=>x.startsWith('https://'));
if(!urls.length)urls.push('https://rpc-gel.inkonchain.com','https://rpc-qnd.inkonchain.com');
const rounds=Number(process.env.ROUNDS??30);
const timeout=Number(process.env.TIMEOUT_MS??5000);
const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.ceil(s.length*p)-1)]??null};
async function rpc(url,method='eth_chainId'){
 const started=performance.now();
 const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[]}),signal:AbortSignal.timeout(timeout)});
 const body=await response.json();
 if(!response.ok||body.error)throw Error('RPC failed: '+(body.error?.message??response.status));
 if(method==='eth_chainId'&&body.result!=='0xdef1')throw Error('Wrong chain');
 return performance.now()-started;
}
for(const url of urls){
 const results={endpoint:new URL(url).hostname,rounds,methods:{}};
 for(const mode of ['warm','cold']){
  const samples=[],errors=[];
  for(let i=0;i<rounds;i++){
   try{
    // warm: repeated requests reuse Node's global undici connection pool.
    // cold: new process is required for truly fresh TCP/TLS; this mode
    // uses cache-busting URL and is only a request-level comparison.
    const u=mode==='cold'?url+(url.includes('?')?'&':'?')+'probe='+i:url;
    samples.push(await rpc(u));
   }catch(e){errors.push(String(e.message));}
   if(mode==='warm')await sleep(100);
  }
  results.methods[mode]={success:samples.length,failures:errors.length,p50:q(samples,.5),p95:q(samples,.95),p99:q(samples,.99),lastError:errors.at(-1)??null};
 }
 console.log(JSON.stringify(results));
}
