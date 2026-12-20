import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {reserveExecution} from './reserve-execution.js';
const url=process.env.TEST_DATABASE_URL;
test('concurrent reservation and budget enforcement',{skip:!url},async()=>{
 const pool=new pg.Pool({connectionString:url});
 try{
 await pool.query(await readFile(new URL('./nonce-budget.sql',import.meta.url),'utf8'));
 const wallet='0x0000000000000000000000000000000000001234',to='0x0000000000000000000000000000000000005678';
 const tx={to,data:'0x12345678',chainId:57073,value:0n,gasLimit:21000n,maxFeePerGas:100000000n,l1FeeCapWei:1000n};
 const policy={enabled:true,emergencyStop:false,contracts:[to],selectors:[tx.data],maxTransactionWei:500000000000000n,maxDailyWei:1000000000000000n};
 await pool.query('DELETE FROM ink_execution_reservations WHERE wallet=$1',[wallet]);
 const results=await Promise.allSettled([0,0,1].map(pendingNonce=>reserveExecution(pool,{wallet,tx,policy,pendingNonce})));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM ink_execution_reservations WHERE wallet=$1',[wallet])).rows[0].n,1);
 await assert.rejects(reserveExecution(pool,{wallet,tx,policy:{...policy,emergencyStop:true},pendingNonce:2}));
 }finally{await pool.end();}
});
