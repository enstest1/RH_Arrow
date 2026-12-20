import {Wallet,Transaction,keccak256} from 'ethers';
import {performance} from 'node:perf_hooks';
const wallet=Wallet.createRandom(); // ephemeral, never funded or persisted
const n=100,results=[];
for(let i=0;i<n;i++){
 const a=performance.now();
 const tx={chainId:57073,type:2,to:wallet.address,nonce:i,value:0n,gasLimit:21000n,maxFeePerGas:100000000n,maxPriorityFeePerGas:1000000n};
 const b=performance.now();const raw=await wallet.signTransaction(tx);const c=performance.now();const hash=keccak256(raw);if(Transaction.from(raw).hash!==hash)throw Error('hash mismatch');
 results.push({prepareMs:b-a,signMs:c-b,verifyMs:performance.now()-c});
}
for(const key of Object.keys(results[0])){const v=results.map(r=>r[key]).sort((a,b)=>a-b);console.log(JSON.stringify({metric:key,n,p50:v[49],p95:v[94],p99:v[98],broadcast:false}));}
