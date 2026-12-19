import {renderMetrics} from './telemetry.js';
import http from 'node:http';
const counters=new Map(),gauges=new Map();
export function count(name,labels='',n=1){const k=name+'{'+labels+'}';counters.set(k,(counters.get(k)||0)+n);}
export function gauge(name,labels='',n=0){gauges.set(name+'{'+labels+'}',n);}
export function startMetrics(port=Number(process.env.METRICS_PORT||9090)){
 const server=http.createServer((req,res)=>{
  if(req.url!=='/metrics'&&req.url!=='/health'){res.writeHead(404);res.end();return;}
  if(req.url==='/health'){res.writeHead(200);res.end('ok');return;}
  res.writeHead(200,{'content-type':'text/plain; version=0.0.4'});res.end(renderMetrics());
 });
 server.listen(port,'0.0.0.0');return server;
}
