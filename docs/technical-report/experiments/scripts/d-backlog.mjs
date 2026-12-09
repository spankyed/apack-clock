/** D2 child process: setup excluded, public operation promotion latency.
 * node --expose-gc experiments/scripts/d-backlog.mjs CHECKOUT OUTPUT_JSON PROCESS_INDEX [--smoke]
 * Separate processes are orchestrated sequentially by df-run-benchmarks.py.
 */
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {cpus,totalmem} from 'node:os';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const [repoArg,outArg,pidArg]=process.argv.slice(2),smoke=process.argv.includes('--smoke');
if(!outArg)throw Error('CHECKOUT OUTPUT_JSON PROCESS_INDEX required');
const repo=resolve(repoArg),out=resolve(outArg),processIndex=Number(pidArg??0),profiles=['deadline','exact'],mods={};
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'',`Modified src/ files in ${repo}; use a clean checkout.`);
for(const p of profiles)mods[p]=await import(pathToFileURL(resolve(repo,'src',`${p}-clock/clock.ts`)));
const config={pendingCounts:smoke?[128]:[128,4096,32768],reachedCounts:'unique {0,16,min(128,n-1),n-1}',warmups:smoke?0:2,repetitions:smoke?1:5,illustrativeBudgetsMs:[1,16.7],operations:['now','suspend','resume','until-registration','cancellation','timer-wake'],gcBeforeMeasurement:!!global.gc};
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
function prepare(profile,n,k,operation){
  let raw=0,wall=0,timer,turn;let callbacks=0,start,firstCallbackMs;
  const counts={monotonicReads:0,wallReads:0,arms:0,cancellations:0,turns:0};
  const c=new mods[profile].ClockController({monotonic:()=>{counts.monotonicReads++;return raw;},wall:()=>{counts.wallReads++;return wall;},
    timer:(ms,run)=>{const t={ms,run};timer=t;counts.arms++;return()=>{if(timer===t)timer=undefined;counts.cancellations++;};},turn:run=>{assert.equal(turn,undefined);turn=run;counts.turns++;}});
  const callback=()=>{callbacks++;if(firstCallbackMs===undefined)firstCallbackMs=performance.now()-start;};
  const cancelControl=c.clock.after(1,callback);
  for(let i=0;i<n-1;i++)c.clock.until(100000+i,callback);
  assert.equal(c.waiting(),n);assert.equal(callbacks,0);
  if(operation==='resume')c.suspend();
  raw=operation==='timer-wake'?1:.25;
  wall=99999+k;
  const before={...counts};
  global.gc?.();
  const invoke=()=>{
    if(operation==='now')c.clock.now();
    else if(operation==='suspend')c.suspend();
    else if(operation==='resume')c.resume();
    else if(operation==='until-registration')c.clock.until(100000000,callback);
    else if(operation==='cancellation')cancelControl();
    else {const t=timer;assert.ok(t);timer=undefined;t.run();}
  };
  start=performance.now();invoke();const ms=performance.now()-start;
  const delta=Object.fromEntries(Object.keys(counts).map(key=>[key,counts[key]-before[key]]));
  const expectedWaiting=n+(operation==='until-registration'?1:0)-(operation==='cancellation'||operation==='timer-wake'?1:0);
  assert.equal(c.waiting(),expectedWaiting);
  assert.equal(callbacks,operation==='timer-wake'?1:0);
  const internal=mods[profile].clockInternals.get(c);
  const expectedDeadline=k<n-1?100000+k:operation==='until-registration'?100000000:undefined;
  assert.equal(internal.nextDeadline(),expectedDeadline!==undefined&&profile==='exact'?BigInt(expectedDeadline)<<1074n:expectedDeadline);
  const queuedTurns=turn===undefined?0:1,liveTimers=timer===undefined?0:1;
  c.close();assert.equal(c.waiting(),0);assert.equal(timer,undefined);turn?.();assert.equal(callbacks,operation==='timer-wake'?1:0);
  return {ms,firstCallbackMs:firstCallbackMs??null,delta,callbacks,queuedTurns,liveTimers};
}
const points=[];for(const n of config.pendingCounts)for(const k of new Set([0,16,Math.min(128,n-1),n-1]))for(const operation of config.operations)for(const profile of profiles)points.push({profile,n,k,operation});
// Rotating deterministic order across independent processes; all warmups are excluded from results.
const offset=Math.floor(points.length*(processIndex%3)/3),order=points.slice(offset).concat(points.slice(0,offset));
const samples=[];
for(const point of order){for(let i=0;i<config.warmups;i++)prepare(point.profile,point.n,point.k,point.operation);const measured=[];for(let i=0;i<config.repetitions;i++)measured.push(prepare(point.profile,point.n,point.k,point.operation));samples.push({...point,measured});}
const evidence={experiment:'D2',processIndex,revision:execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),scriptSha256:sha(fileURLToPath(import.meta.url)),sourceHashes:Object.fromEntries(profiles.map(p=>[p,sha(resolve(repo,'src',`${p}-clock/clock.ts`))])),
  environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemory:totalmem(),utc:new Date().toISOString()},config,
  method:'n pending includes one active-time wait due at 1 and n-1 distinct unresolved wall targets 100000+i. A wall intervention reaches exactly k targets. now/suspend/resume/until-registration/cancel are measured without dispatching user callbacks. Cancelling the controlling active-time wait forces reconciliation and observes all k wall targets. Timer wake runs exactly one callback; firstCallbackMs is measured at entry to its one-increment callback and total wake ms includes that callback and subsequent reconciliation. Construction, registration, optional initial suspension, GC, assertions, closing and source imports are outside timing. No event-loop latency or real I/O is measured. n=32768 is labelled an adversarial backlog.',samples};
mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({experiment:'D2',processIndex,points:samples.length,measurements:samples.length*config.repetitions,smoke}));
