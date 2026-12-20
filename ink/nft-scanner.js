import pg from 'pg';
import {id} from 'ethers';
import {setTimeout as sleep} from 'node:timers/promises';
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
const rpc=process.env.INK_RPC_URL||'https://rpc-gel.inkonchain.com';
const topic=id('Transfer(address,address,uint256)'),zero='0x'+'0'.repeat(64);
const hex=n=>'0x'+n.toString(16);
async function call(method,params=[]){const r=await fetch(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(10000)});const j=await r.json();if(!r.ok||j.error)throw Error('RPC '+method+' failed');return j.result;}
async function scan(){
 if(await call('eth_chainId')!=='0xdef1')throw Error('wrong chain');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_scan_cursor (name text primary key, next_block bigint not null)');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_mints (block_number bigint, block_hash text, tx_hash text, log_index integer, contract text, token_id text, recipient text, observed_at timestamptz default now(), primary key(block_hash,log_index))');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_receipts (tx_hash text primary key, block_hash text not null, block_number bigint, tx_index integer, gas_used numeric, effective_gas_price numeric, l1_fee numeric, status integer, enriched_at timestamptz default now())');
 await pool.query('CREATE INDEX IF NOT EXISTS ink_nft_mints_tx_idx ON ink_nft_mints(tx_hash)');
 const head=Number(BigInt(await call('eth_blockNumber')));
 await pool.query("INSERT INTO ink_nft_scan_cursor VALUES ('erc721', $1) ON CONFLICT DO NOTHING",[Math.max(0,head-3600)]);
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_observed_calls (tx_hash text primary key, contract text, selector text, block_number bigint, tx_index integer, status integer, gas_used numeric, effective_gas_price numeric, l1_fee numeric)');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_abi_discovery (contract text primary key, abi jsonb, checked_at timestamptz default now(), verified boolean not null)');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_block_times (block_number bigint primary key, block_hash text, block_time timestamptz)');
 await pool.query('CREATE TABLE IF NOT EXISTS ink_nft_target_review (contract text primary key, state_methods jsonb, mint_methods jsonb, status text default \'pending_review\', updated_at timestamptz default now())');
 let lastReport=0,lastEnrich=0,lastCalls=0,lastAnalysis=0,lastDiscovery=0,lastLaunch=0;
 async function launchReport(){
 const q=await pool.query(`WITH bins AS (SELECT lower(m.contract) AS contract,date_trunc('minute',b.block_time) AS minute,count(*)::int AS mints,count(DISTINCT m.tx_hash)::int AS txs FROM ink_nft_mints m JOIN ink_nft_block_times b ON b.block_number=m.block_number AND b.block_hash=m.block_hash WHERE b.block_time>now()-interval '1 hour' GROUP BY 1,2) SELECT contract,min(minute) AS first_observed_minute,max(minute) AS last_observed_minute,sum(mints)::int AS observed_mints,max(mints) AS peak_mints_per_minute,sum(txs)::int AS transactions FROM bins GROUP BY contract ORDER BY observed_mints DESC LIMIT 20`);
 console.log(JSON.stringify({type:'nft_launch_activity',scope:'covered blocks only; not verified launch or sellout',collections:q.rows}));
 const timing=await pool.query(`WITH recent AS (SELECT DISTINCT tx_hash,block_number,block_hash FROM ink_nft_mints WHERE observed_at>now()-interval '15 minutes'), first_seen AS (SELECT payload->>'hash' AS hash,min(event_at) AS seen FROM ink_telemetry WHERE event_type='subblock_tx_observed' AND event_at>now()-interval '20 minutes' GROUP BY 1) SELECT count(*)::int AS eligible,count(s.hash)::int AS matched,avg(extract(epoch FROM (b.block_time-s.seen))*1000) AS mean_block_timestamp_minus_seen_ms FROM recent m JOIN ink_nft_block_times b ON b.block_number=m.block_number AND b.block_hash=m.block_hash LEFT JOIN first_seen s ON s.hash=m.tx_hash`);
 console.log(JSON.stringify({type:'nft_subblock_correlation',scope:'block timestamp difference, not actual inclusion latency',...timing.rows[0]}));
 }

 async function discoverAbis(){
 const q=await pool.query(`SELECT lower(m.contract) AS contract,count(*) AS n FROM ink_nft_mints m LEFT JOIN ink_nft_abi_discovery a ON a.contract=lower(m.contract) WHERE a.contract IS NULL OR (NOT a.verified AND a.checked_at<now()-interval '1 day') GROUP BY lower(m.contract) ORDER BY n DESC LIMIT 3`);
 for(const {contract} of q.rows){try{
 const res=await fetch('https://explorer.inkonchain.com/api/v2/smart-contracts/'+contract,{signal:AbortSignal.timeout(5000)});
 if(!res.ok&&res.status!==404)throw Error('explorer HTTP '+res.status);
 const j=res.ok?await res.json():{};
 const verified=j.is_verified===true&&Array.isArray(j.abi);
 await pool.query('INSERT INTO ink_nft_abi_discovery(contract,abi,verified) VALUES($1,$2,$3) ON CONFLICT(contract) DO UPDATE SET abi=excluded.abi,verified=excluded.verified,checked_at=now()',[contract,verified?JSON.stringify(j.abi):null,verified]);
 const state=verified?j.abi.filter(x=>x.type==='function'&&['view','pure'].includes(x.stateMutability)&&x.outputs?.length===1&&x.outputs[0].type==='bool'&&/mint|sale|public/i.test(x.name)).map(x=>x.name):[];
 const mint=verified?j.abi.filter(x=>x.type==='function'&&['payable','nonpayable'].includes(x.stateMutability)&&/mint/i.test(x.name)).map(x=>x.name):[];
 const liquidityLike=verified&&j.abi.some(x=>x.type==='function'&&/^(uniswapV3MintCallback|increaseLiquidity|decreaseLiquidity|positions)$/.test(x.name));
 const safeState=verified?j.abi.filter(x=>x.type==='function'&&['view','pure'].includes(x.stateMutability)&&x.inputs?.length===0&&x.outputs?.length===1&&x.outputs[0].type==='bool'&&/^(publicSaleActive|publicMintActive|mintOpen|mintActive|saleActive|isMintOpen|isPublicSaleActive)$/i.test(x.name)).map(x=>x.name):[];
 let erc721=false;
 if(verified&&!liquidityLike&&safeState.length&&mint.length){try{const result=await call('eth_call',[{to:contract,data:'0x01ffc9a780ac58cd'+'0'.repeat(56)},'latest']);erc721=BigInt(result)===1n;}catch{}}
 if(verified&&erc721&&!liquidityLike&&safeState.length&&mint.length)await pool.query('INSERT INTO ink_nft_target_review(contract,state_methods,mint_methods) VALUES($1,$2,$3) ON CONFLICT(contract) DO UPDATE SET state_methods=excluded.state_methods,mint_methods=excluded.mint_methods,updated_at=now()',[contract,JSON.stringify(safeState),JSON.stringify(mint)]);
 console.log(JSON.stringify({type:'nft_abi_discovery',contract,verified,stateCandidates:state,mintCandidates:mint}));
 }catch(e){console.log(JSON.stringify({type:'nft_abi_discovery_error',contract,error:e.message}));}}
 }

 async function analyze(){
 const q=await pool.query(`WITH recent AS (SELECT * FROM ink_nft_observed_calls WHERE block_number >= (SELECT coalesce(max(block_number),0)-3600 FROM ink_nft_observed_calls)), classified AS (
 SELECT c.*, EXISTS(SELECT 1 FROM ink_nft_mints m WHERE m.tx_hash=c.tx_hash AND lower(m.contract)=c.contract) AS minted FROM recent c
 ), known AS (SELECT DISTINCT contract,selector FROM classified WHERE minted AND status=1)
 SELECT c.contract,c.selector,count(*)::int AS attempts,count(*) FILTER(WHERE minted AND status=1)::int AS confirmed_mints,count(*) FILTER(WHERE status=0)::int AS reverted,count(*) FILTER(WHERE status=1 AND NOT minted)::int AS success_without_mint,
 round(100.0*count(*) FILTER(WHERE minted AND status=1)/count(*),2) AS observed_mint_pct,
 avg(gas_used*effective_gas_price+l1_fee) FILTER(WHERE minted AND status=1) AS mean_complete_mint_fee_wei,
 avg(gas_used*effective_gas_price+l1_fee) FILTER(WHERE status=0) AS mean_complete_revert_fee_wei,
 percentile_cont(0.5) WITHIN GROUP(ORDER BY tx_index) FILTER(WHERE minted AND status=1) AS median_mint_position,
 count(*) FILTER(WHERE l1_fee IS NULL)::int AS missing_l1_fee
 FROM classified c JOIN known k USING(contract,selector) GROUP BY c.contract,c.selector HAVING count(*)>=10 ORDER BY attempts DESC LIMIT 30`);
 console.log(JSON.stringify({type:'nft_strategy_analysis',scope:'observed direct calls; last 3600 observed blocks; not causal',groups:q.rows}));
 }

 async function observeCalls(){
 const q=await pool.query('SELECT DISTINCT contract FROM ink_nft_mints WHERE observed_at > now()-interval \'1 hour\' LIMIT 100');
 const targets=new Set(q.rows.map(x=>x.contract.toLowerCase()));
 const head=Number(BigInt(await call('eth_blockNumber')))-20;
 const cursor=await pool.query("INSERT INTO ink_nft_scan_cursor VALUES ('calls',$1) ON CONFLICT DO NOTHING",[Math.max(0,head-100)]);
 const from=Number((await pool.query("SELECT next_block FROM ink_nft_scan_cursor WHERE name='calls'")).rows[0].next_block);
 if(from>head)return;
 for(let height=from;height<=Math.min(head,from+7);height++){
 const b=await call('eth_getBlockByNumber',[hex(height),true]);
 if(!b)return;
 await pool.query('INSERT INTO ink_nft_block_times VALUES($1,$2,to_timestamp($3)) ON CONFLICT(block_number) DO UPDATE SET block_hash=excluded.block_hash,block_time=excluded.block_time',[height,b.hash,Number(BigInt(b.timestamp))]);
 let n=0;
 for(const t of b.transactions){if(!t.to||!targets.has(t.to.toLowerCase()))continue;
 const r=await call('eth_getTransactionReceipt',[t.hash]);if(!r||r.blockHash!==b.hash)throw Error('receipt mismatch');
 const num=x=>x==null?null:BigInt(x).toString();
 await pool.query('INSERT INTO ink_nft_observed_calls VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING',[t.hash,t.to.toLowerCase(),t.input.slice(0,10),height,num(r.transactionIndex),num(r.status),num(r.gasUsed),num(r.effectiveGasPrice),num(r.l1Fee)]);n++;}
 await pool.query("UPDATE ink_nft_scan_cursor SET next_block=$1 WHERE name='calls'",[height+1]);
 console.log(JSON.stringify({type:'nft_observed_calls',block:height,calls:n,lag:head-height}));
 }
 }

 async function enrich(){
 const q=await pool.query('SELECT DISTINCT m.tx_hash FROM ink_nft_mints m WHERE NOT EXISTS (SELECT 1 FROM ink_nft_receipts r WHERE r.tx_hash=m.tx_hash) LIMIT 10');
 let inserted=0;
 for(const row of q.rows){try{const r=await call('eth_getTransactionReceipt',[row.tx_hash]);if(!r)continue;
 const num=x=>x==null?null:BigInt(x).toString();
 const v=await pool.query('INSERT INTO ink_nft_receipts(tx_hash,block_hash,block_number,tx_index,gas_used,effective_gas_price,l1_fee,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING',[row.tx_hash,r.blockHash,num(r.blockNumber),num(r.transactionIndex),num(r.gasUsed),num(r.effectiveGasPrice),num(r.l1Fee),num(r.status)]);inserted+=v.rowCount;
 }catch{break;}}
 console.log(JSON.stringify({type:'nft_receipt_enrichment',requested:q.rowCount,inserted}));
 }

 while(true){try{
 if(Date.now()-lastLaunch>60000){lastLaunch=Date.now();try{await launchReport();}catch(e){console.log(JSON.stringify({type:'nft_launch_error',error:e.message}));}}
 if(Date.now()-lastDiscovery>120000){lastDiscovery=Date.now();try{await discoverAbis();}catch(e){console.log(JSON.stringify({type:'nft_abi_discovery_error',error:e.message}));}}
 if(Date.now()-lastAnalysis>60000){lastAnalysis=Date.now();try{await analyze();}catch(e){console.log(JSON.stringify({type:'nft_analysis_error',error:e.message}));}}
 if(Date.now()-lastCalls>3000){lastCalls=Date.now();await observeCalls();}
 if(Date.now()-lastEnrich>15000){lastEnrich=Date.now();await enrich();}
 if(Date.now()-lastReport>60000){const stats=await pool.query(`SELECT contract,count(*)::int AS mints,count(DISTINCT tx_hash)::int AS transactions FROM ink_nft_mints WHERE observed_at>now()-interval '15 minutes' GROUP BY contract ORDER BY mints DESC LIMIT 20`);console.log(JSON.stringify({type:'nft_collection_activity',window:'15m observation time',collections:stats.rows}));lastReport=Date.now();}
 const tip=Number(BigInt(await call('eth_blockNumber')))-20;
 const from=Number((await pool.query("SELECT next_block FROM ink_nft_scan_cursor WHERE name='erc721'")).rows[0].next_block);
 if(from>tip){await sleep(5000);continue;}
 const to=Math.min(from+49,tip);
 const logs=await call('eth_getLogs',[{fromBlock:hex(from),toBlock:hex(to),topics:[topic,zero]}]);
 const c=await pool.connect();let count=0;
 try{await c.query('BEGIN');for(const l of logs){if(l.removed||l.topics.length!==4||l.data!=='0x')continue;
 const q=await c.query('INSERT INTO ink_nft_mints(block_number,block_hash,tx_hash,log_index,contract,token_id,recipient) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',[Number(BigInt(l.blockNumber)),l.blockHash,l.transactionHash,Number(BigInt(l.logIndex)),l.address,BigInt(l.topics[3]).toString(),'0x'+l.topics[2].slice(-40)]);count+=q.rowCount;}
 await c.query("UPDATE ink_nft_scan_cursor SET next_block=$1 WHERE name='erc721'",[to+1]);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 console.log(JSON.stringify({type:'nft_scan_batch',from,to,inserted:count,lag:tip-to}));
 await sleep(1500);
 }catch(e){console.log(JSON.stringify({type:'nft_scan_retry',error:e.message}));await sleep(15000);}}
}
await scan();
