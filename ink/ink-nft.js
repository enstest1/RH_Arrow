import { ethers } from 'ethers';
export const INK = Object.freeze({chainId:57073, rpc:'https://rpc-gel.inkonchain.com'});
export function validateMint({contract, data, valueEth='0', quantity=1}) {
 if(!ethers.isAddress(contract)) throw Error('Invalid NFT contract');
 if(!/^0x(?:[0-9a-fA-F]{2}){4,}$/.test(data)) throw Error('Mint calldata required; no guessed ABI');
 if(!Number.isSafeInteger(quantity)||quantity<1) throw Error('Invalid quantity');
 const value=ethers.parseEther(String(valueEth));
 if(value<0n) throw Error('Invalid mint value');
 return {to:ethers.getAddress(contract),data,value};
}
export async function connectInk(rpc=INK.rpc, Provider=ethers.JsonRpcProvider) {
 const provider=new Provider(rpc,INK.chainId,{staticNetwork:true});
 const network=await provider.getNetwork();
 if(network.chainId!==57073n) throw Error('RPC is not Ink mainnet');
 return provider;
}
export async function preflight(provider,tx,{maxTotalEth='0.02'}={}) {
 const [gas,fees]=await Promise.all([provider.estimateGas(tx),provider.getFeeData()]);
 const gasPrice=fees.maxFeePerGas??fees.gasPrice;
 if(gasPrice==null) throw Error('Cannot price gas');
 const maxFeePerGas=gasPrice;
 const maxPriorityFeePerGas=fees.maxPriorityFeePerGas??0n;
 const total=tx.value+gas*maxFeePerGas;
 if(total>ethers.parseEther(String(maxTotalEth))) throw Error('Spending cap exceeded');
 await provider.call(tx);
 return {gasLimit:gas*120n/100n,maxFeePerGas,maxPriorityFeePerGas,total};
}
export async function watchMintState(provider,{contract,abi,method,args=[],intervalMs=150,onChange,signal}) {
 if(intervalMs<50) throw Error('Polling below 50ms not allowed');
 const c=new ethers.Contract(contract,abi,provider);
 let previous,reads=0;
 while(!signal?.aborted){
  const started=performance.now();
  try {const current=String(await c[method](...args));reads++;
   if(previous!==undefined&&current!==previous) await onChange({previous,current,detectedAt:new Date().toISOString(),readMs:performance.now()-started});
   previous=current;
  }catch(e){if(signal?.aborted)break;throw e;}
  await new Promise(resolve=>setTimeout(resolve,intervalMs));
 }
 return reads;
}
export async function broadcastMint(wallet,tx,fee,{maxTotalEth='0.02',send=false}={}){
 if(!send) throw Error('Live sending disabled; explicitly set send=true');
 const gasCost=fee.gasLimit*fee.maxFeePerGas;
 if(tx.value+gasCost>ethers.parseEther(String(maxTotalEth))) throw Error('Spending cap exceeded');
 const started=performance.now();
 const response=await wallet.sendTransaction({...tx,gasLimit:fee.gasLimit,maxFeePerGas:fee.maxFeePerGas,maxPriorityFeePerGas:fee.maxPriorityFeePerGas,chainId:57073});
 const acceptedMs=performance.now()-started;
 const receipt=await response.wait();
 return {hash:response.hash,acceptedMs,blockNumber:receipt?.blockNumber,status:receipt?.status,gasUsed:receipt?.gasUsed?.toString()};
}
