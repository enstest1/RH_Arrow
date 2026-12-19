import {performance} from 'node:perf_hooks';
import {ethers} from 'ethers';
export function summarize(samples){
 const s=[...samples].sort((a,b)=>a-b);
 const q=p=>s.length?s[Math.min(s.length-1,Math.ceil(s.length*p)-1)]:null;
 return {count:s.length,p50:q(.5),p95:q(.95),p99:q(.99),min:s[0]??null,max:s.at(-1)??null};
}
export async function benchmark(url,{count=50,timeoutMs=4000,fetcher=fetch}={}){
 if(!/^https:\/\//.test(url))throw Error('HTTPS RPC required');
 const samples=[],errors=[];
 for(let i=0;i<count;i++){
  const start=performance.now();
  try{
   const res=await fetcher(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:i+1,method:'eth_chainId',params:[]}),signal:AbortSignal.timeout(timeoutMs)});
   const body=await res.json();
   if(!res.ok||body.result!=='0xdef1')throw Error('Unexpected chain ID or HTTP error');
   samples.push(performance.now()-start);
  }catch(e){errors.push(String(e.message));}
 }
 return {url,...summarize(samples),errors:errors.length,lastError:errors.at(-1)??null};
}
if(process.argv[1]?.endsWith('/benchmark.js')){
 const urls=process.argv.slice(2);
 if(!urls.length){console.error('Usage: node ink/benchmark.js https://RPC [https://RPC2]');process.exitCode=1;}
 else for(const url of urls) console.log(JSON.stringify(await benchmark(url),null,2));
}
