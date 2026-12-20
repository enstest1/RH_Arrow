import {Interface, getAddress} from 'ethers';
const methods=['mint(uint256)','publicMint(uint256)','mint(address,uint256)','mint(uint256,address)','mintTo(address,uint256)','mintPublic(uint256)','mintWithSignature(address,uint256,bytes)','mintSeaDrop(address,uint256,address,address,address,bytes32,bytes32,bytes32)'];
const iface=new Interface(methods.map(x=>'function '+x));
const selectors=new Map(methods.map(m=>{const f=iface.getFunction(m);return [f.selector,{signature:m,fragment:f}]}));
export function decodeCandidate(tx){
 const data=tx.input??tx.data??'0x';
 const match=selectors.get(data.slice(0,10).toLowerCase());
 if(!match)return null;
 try{const decoded=iface.decodeFunctionData(match.fragment,data);return {hash:tx.hash??null,to:tx.to??null,selector:data.slice(0,10),signature:match.signature,args:Array.from(decoded,x=>typeof x==='bigint'?x.toString():String(x)),valueWei:tx.value?.toString?.()??null};}catch{return null;}
}
export function candidateSummary(txs){return txs.map(decodeCandidate).filter(Boolean)}
export function scoreStrategy(s){
 const n=Number(s.attempts||0),wins=Number(s.successes||0),cost=Number(s.totalGasEth||0),lat=Number(s.p95DetectionToInclusionMs||0);
 if(n<10)return {score:null,reason:'insufficient sample',attempts:n};
 return {score:Math.round(1000*(wins/n)-Math.min(200,lat/10)-Math.min(200,cost/n*1000)),winRate:wins/n,attempts:n,warning:'observational ranking; not causal evidence'};
}
