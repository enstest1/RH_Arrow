import {reserveExecution} from './reserve-execution.js';
import {validateExecution} from './execution-policy.js';
import {loadVault} from './wallet-vault.js';
import {keccak256} from 'ethers';
export async function prepareExecution(pool,provider,tx,policy){
 if(process.env.INK_PREPARE_ENABLED!=='true')throw Error('preparation disabled');
 if(BigInt(await provider.send('eth_chainId',[]))!==57073n)throw Error('wrong network');
 validateExecution(tx,policy);
 const wallet=await loadVault();
 const nonce=await provider.getTransactionCount(wallet.address,'pending');
 const reservation=await reserveExecution(pool,{wallet:wallet.address,tx,policy,pendingNonce:nonce});
 // Never broadcast from this module. Uncertain reservations require reconciliation.
 const {l1FeeCapWei,...unsigned}=tx;
 const raw=await wallet.signTransaction({...unsigned,nonce,chainId:57073,type:2});
 const hash=keccak256(raw);
 const q=await pool.query("UPDATE ink_execution_reservations SET status='signed',tx_hash=$2 WHERE id=$1 AND status='reserved' AND expires_at>now() RETURNING id",[reservation.id,hash]);
 if(q.rowCount!==1)throw Error('reservation expired or changed');
 return {reservationId:reservation.id,hash,raw};
}
export async function reconcileExecution(pool,provider,id){
 const q=await pool.query('SELECT * FROM ink_execution_reservations WHERE id=$1',[id]);
 const row=q.rows[0];if(!row?.tx_hash)return {status:'unresolved'};
 const receipt=await provider.getTransactionReceipt(row.tx_hash);
 if(!receipt)return {status:'unresolved'};
 const block=await provider.getBlock(receipt.blockNumber);
 if(!block||block.hash!==receipt.blockHash)return {status:'unresolved'};
 // Report only; final budget settlement requires finalized receipt and fee accounting.
 return {status:receipt.status===1?'observed_success':'observed_revert',hash:row.tx_hash,blockNumber:receipt.blockNumber};
}
