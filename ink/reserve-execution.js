import {validateExecution} from './execution-policy.js';
import {getAddress} from 'ethers';
import {randomUUID} from 'node:crypto';
export async function reserveExecution(pool,{wallet,tx,policy,pendingNonce,ttlMs=15000}){
 const address=getAddress(wallet).toLowerCase();
 if(!Number.isSafeInteger(pendingNonce)||pendingNonce<0)throw Error('invalid pending nonce');
 if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>60000)throw Error('invalid expiry');
 const c=await pool.connect();
 try{
 await c.query('BEGIN');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[address+':57073']);
 const q=await c.query(`SELECT coalesce(sum(reserved_wei),0)::text AS spent FROM ink_execution_reservations WHERE wallet=$1 AND chain_id=57073 AND (status IN ('reserved','signed','broadcast','uncertain') OR (status IN ('confirmed','reverted') AND created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))`,[address]);
 const total=validateExecution(tx,policy,BigInt(q.rows[0].spent));
 const existing=await c.query("SELECT nonce FROM ink_execution_reservations WHERE wallet=$1 AND chain_id=57073 AND (nonce=$2 OR status IN ('reserved','signed','broadcast','uncertain')) LIMIT 1",[address,pendingNonce]);
 if(existing.rowCount)throw Error('existing nonce or unresolved reservation; reconcile first');
 const id=randomUUID();
 await c.query("INSERT INTO ink_execution_reservations(id,wallet,chain_id,nonce,contract,reserved_wei,expires_at,status) VALUES($1,$2,57073,$3,$4,$5,now()+$6::int*interval '1 millisecond','reserved')",[id,address,pendingNonce,getAddress(tx.to).toLowerCase(),total.toString(),ttlMs]);
 await c.query('COMMIT');
 return {id,nonce:pendingNonce,reservedWei:total.toString()};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
