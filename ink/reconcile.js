import {Transaction,Interface,id} from 'ethers';
export function decodeRaw(raw,registry){
 const tx=Transaction.from(raw);const abi=registry[(tx.to||'').toLowerCase()];if(!abi)return null;
 try{const parsed=new Interface(abi).parseTransaction({data:tx.data,value:tx.value});if(!parsed)return null;return {hash:tx.hash,to:tx.to,method:parsed.signature,valueWei:tx.value.toString()};}catch{return null;}
}
export function reconcileReceipt(candidate,receipt,observedAt,confirmedAt=Date.now()){
 if(!receipt)return {status:'pending',hash:candidate.hash};
 const logs=receipt.logs||[];const transfer=id('Transfer(address,address,uint256)');const single=id('TransferSingle(address,address,address,uint256,uint256)');const batch=id('TransferBatch(address,address,address,uint256[],uint256[])');const zero='0x'+'0'.repeat(64);
 const mintLogs=logs.filter(l=>{const t=l.topics||[];return (t[0]===transfer&&t.length===4&&t[1]===zero)||((t[0]===single||t[0]===batch)&&t[2]===zero);});
 return {hash:candidate.hash,status:Number(receipt.status)===1?(mintLogs.length?'mint_confirmed':'success_no_mint_log'):'reverted',blockNumber:Number(receipt.blockNumber),gasUsed:String(receipt.gasUsed),feeWei:(BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice??receipt.gasPrice??0)).toString(),observedToReceiptMs:confirmedAt-observedAt,mintLogCount:mintLogs.length};
}
