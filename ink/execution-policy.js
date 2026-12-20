import {Interface,getAddress} from 'ethers';
export function validateExecution(tx,policy,spentWei=0n){
 if(policy.enabled!==true||policy.emergencyStop!==false)throw Error('execution disabled');
 if(BigInt(tx.chainId)!==57073n)throw Error('wrong chain');
 if(!policy.contracts.map(getAddress).includes(getAddress(tx.to)))throw Error('contract not approved');
 if(!policy.selectors?.includes(tx.data?.slice(0,10).toLowerCase()))throw Error('selector not approved');
 const value=BigInt(tx.value??0),gas=BigInt(tx.gasLimit),fee=BigInt(tx.maxFeePerGas),spent=BigInt(spentWei);
 if(value<0n||gas<=0n||fee<=0n||spent<0n)throw Error('invalid expenditure');
 if(tx.l1FeeCapWei==null)throw Error('L1 fee cap required');
 const l1=BigInt(tx.l1FeeCapWei);if(l1<0n)throw Error('invalid L1 fee cap');
 const total=value+gas*fee+l1;
 if(total>BigInt(policy.maxTransactionWei)||spent+total>BigInt(policy.maxDailyWei))throw Error('spending cap exceeded');
 return total;
}
export async function readMintOpen(provider,config){
 const iface=new Interface(config.abi);
 const fragment=iface.getFunction(config.method);
 if(!['view','pure'].includes(fragment.stateMutability))throw Error('not read-only');
 const data=iface.encodeFunctionData(fragment,config.args??[]);
 const raw=await provider.call({to:getAddress(config.contract),data});
 const result=iface.decodeFunctionResult(fragment,raw);
 if(result.length!==1||typeof result[0]!=='boolean')throw Error('expected explicit boolean mint state');
 return result[0]===config.openValue;
}
