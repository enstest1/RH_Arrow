import {Pool} from 'pg';
import {performance} from 'node:perf_hooks';
const endpoint=process.env.DATABASE_URL;
const pool=endpoint?new Pool({connectionString:endpoint,max:3,connectionTimeoutMillis:4000}):null;
let queue=[],writing=false,ready=false,dropped=0;
const counters=new Map(),histograms=new Map(),gauges=new Map();
const buckets=[5,10,25,50,100,200,500,1000,2500,5000,10000];
function key(name,labels){return name+'|'+JSON.stringify(labels)}
export function increment(name,labels={},value=1){const k=key(name,labels);counters.set(k,(counters.get(k)||0)+value);}
export function observe(name,value,labels={}){if(!Number.isFinite(value)||value<0)return;const k=key(name,labels);const h=histograms.get(k)||{count:0,sum:0,buckets:buckets.map(()=>0)};h.count++;h.sum+=value;buckets.forEach((b,i)=>{if(value<=b)h.buckets[i]++});histograms.set(k,h);}
export function setGauge(name,value,labels={}){if(Number.isFinite(value))gauges.set(key(name,labels),value);}
function fmt(k,extra={}){const [name,j]=k.split('|');const l={...JSON.parse(j),...extra};const pairs=Object.entries(l).map(([a,b])=>a+'="'+String(b).replaceAll('\\','\\\\').replaceAll('"','\\"')+'"');return name+(pairs.length?'{'+pairs.join(',')+'}':'');}
export function renderMetrics(){const lines=['# HELP ink_telemetry_dropped_total Events discarded due to bounded queue','# TYPE ink_telemetry_dropped_total counter','ink_telemetry_dropped_total '+dropped,'ink_telemetry_queue_depth '+queue.length,'ink_telemetry_database_ready '+Number(ready)];
 for(const [k,v] of counters)lines.push(fmt(k)+' '+v);
 for(const [k,v] of gauges)lines.push(fmt(k)+' '+v);
 for(const [k,h] of histograms){buckets.forEach((b,i)=>lines.push(fmt(k,{le:b}).replace('}', '}').replace(/^([^{}]+)(\{.*\})?$/,(_,n,l)=>n+'_bucket'+(l||''))+' '+h.buckets[i]));lines.push(fmt(k,{le:'+Inf'}).replace(/^([^{}]+)(\{.*\})?$/,(_,n,l)=>n+'_bucket'+(l||''))+' '+h.count);lines.push(fmt(k).replace(/^([^{}]+)(\{.*\})?$/,(_,n,l)=>n+'_sum'+(l||''))+' '+h.sum);lines.push(fmt(k).replace(/^([^{}]+)(\{.*\})?$/,(_,n,l)=>n+'_count'+(l||''))+' '+h.count);}
 return lines.join('\n')+'\n';}
export async function initStore(){if(!pool)return;try{await pool.query(`CREATE TABLE IF NOT EXISTS ink_telemetry (id BIGSERIAL PRIMARY KEY, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), event_at TIMESTAMPTZ NOT NULL, event_type TEXT NOT NULL, source TEXT NOT NULL, payload JSONB NOT NULL)`);await pool.query('CREATE INDEX IF NOT EXISTS ink_telemetry_event_time ON ink_telemetry(event_at DESC)');await pool.query('CREATE INDEX IF NOT EXISTS ink_telemetry_type_time ON ink_telemetry(event_type,event_at DESC)');ready=true;const check=await pool.query('SELECT count(*)::int AS rows FROM ink_telemetry');console.log(JSON.stringify({type:'telemetry_database_readback',at:new Date().toISOString(),rows:check.rows[0].rows,ready:true}));}catch(e){console.error('telemetry_database_init_failed',e.message);}}
export function record(type,data={},source='ink-monitor'){
 const event={v:2,type,source,at:new Date().toISOString(),monoMs:Math.round(performance.now()),...data};
 console.log(JSON.stringify(event));
 increment('ink_events_total',{type,source});
 if(type==='rpc_sample'){for(const [method,ms] of Object.entries(data.latencyMs||{}))observe('ink_rpc_latency_ms',ms,{method,endpoint:data.rpcHost||'unknown'});setGauge('ink_block_age_ms',data.blockAgeMs??0);setGauge('ink_block_height',data.block??0);}
 if(type==='subblocks_fragment'){if(data.interArrivalMs!==null)observe('ink_subblock_interarrival_ms',data.interArrivalMs);setGauge('ink_subblock_index',Number(data.index));}
 if(type.endsWith('_error')||type.includes('gap')||type.includes('stale'))increment('ink_alert_events_total',{type});
 if(pool){if(queue.length>=5000){queue.shift();dropped++;}queue.push(event);void flush();}
 return event;
}
async function flush(){if(writing||!ready||!pool||!queue.length)return;writing=true;try{while(queue.length){const batch=queue.slice(0,100);const values=[],params=[];for(const e of batch){const i=params.length;params.push(e.at,e.type,e.source,JSON.stringify(e));values.push('($'+(i+1)+',$'+(i+2)+',$'+(i+3)+',$'+(i+4)+')');}await pool.query('INSERT INTO ink_telemetry(event_at,event_type,source,payload) VALUES '+values.join(','),params);queue.splice(0,batch.length);if(!globalThis.__inkFirstWrite){globalThis.__inkFirstWrite=true;const check=await pool.query('SELECT event_type,recorded_at FROM ink_telemetry ORDER BY id DESC LIMIT 1');console.log(JSON.stringify({type:'telemetry_database_write_verified',at:new Date().toISOString(),lastEvent:check.rows[0]?.event_type,recordedAt:check.rows[0]?.recorded_at}));}}}catch(e){ready=false;console.error('telemetry_database_write_failed',e.message);}finally{writing=false;}}
if(pool)setInterval(async()=>{if(!ready)await initStore();void flush();},10000).unref();
