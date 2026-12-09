// Execute complete driver histories; numerical verification is performed by
// b-independent-oracle.py using Python Fraction and predecessor certificates.
// node experiments/scripts/b-stateful-boundaries.mjs CHECKOUT OUTPUT_DIR
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const repo=path.resolve(process.argv[2]),out=path.resolve(process.argv[3]);
const revision=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(revision,'eaf482aba9478f06b5d1dfe776031f4682aa3807');
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'');
const load=p=>import(pathToFileURL(path.join(repo,p)).href);
const variants={default:(await load('src/testing.ts')).TestClock,deadline:(await load('src/deadline-clock/testing.ts')).TestClock,exact:(await load('src/exact-clock/testing.ts')).TestClock};
const {exactMonotonicSources}=await load('src/exact-clock/exact.ts');
const stringify=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?v.toString():typeof v==='number'&&!Number.isFinite(v)?String(v):v,2)+'\n';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function make(profile,options){
 let readExact;
 // Transparent capture of the already-authoritative exact reader, solely to
 // observe state. No source value, arithmetic, or scheduling code is changed.
 const original=exactMonotonicSources.set;
 if(profile==='exact')exactMonotonicSources.set=function(k,v){readExact=v;return original.call(this,k,v);};
 let t;try{t=new variants[profile](options);}finally{exactMonotonicSources.set=original;}
 const state=()=>({raw:t.elapsed(),active:t.clock.monotonic(),wall:t.clock.now(),waiting:t.waiting(),...(readExact?{exactUnits:readExact().toString()}:{})});
 return{t,state};
}
const starts=[0,Number.MIN_VALUE*8,2**-1022,.1,1,1000,2**52-1,2**53,2**60,2**970];
const durations=[Number.MIN_VALUE,2**-1022,.1,.3,1.1,2,2**40];
const cases=[];
for(const profile of Object.keys(variants))for(const start of starts)for(const d of durations){
 const {t,state}=make(profile,{wall:-Number.MAX_VALUE}),ops=[];
 const doOp=async(op,ms)=>{const before=state();if(op==='advance')await t.advance(ms);else if(op==='suspend')t.suspend();else if(op==='resume')t.resume();else if(op==='setWall')t.setWall(ms);ops.push({op,ms,before,after:state()});};
 try{
  await doOp('advance',start);
  const scale=start>=2**52?2**(Math.floor(Math.log2(start))-52):start>0&&start<=2**-1022?Number.MIN_VALUE:.05;
  await doOp('suspend');await doOp('advance',scale);await doOp('resume');
  await doOp('advance',scale);
  await doOp('suspend');await doOp('advance',2*scale);await doOp('resume');
  await doOp('suspend');await doOp('resume');
  await doOp('setWall',0);
  const before=state(),due=profile==='exact'?undefined:before.active+d;
  let fired=0,at;
  t.clock.after(d,()=>{fired++;at=state();});
  const returned=await t.next();assert.equal(returned,true);assert.equal(fired,1);
  const after=state();
  // Public-call boundary continuation probes retain the same trajectory after
  // the event, rather than accepting a correct rounded reading in isolation.
  await doOp('advance',scale);
  cases.push({profile,start,duration:d,scale,operations:ops.slice(0,-1),before,due,at,after,continuation:ops.at(-1)});
 }finally{t.close();}
}

const mixed=[];
for(const profile of Object.keys(variants))for(const start of [0,.1,2**53,2**60])for(const pause of[false,true]){
 const {t,state}=make(profile,{wall:-Number.MAX_VALUE});const operations=[];
 const op=async(kind,ms)=>{const before=state();if(kind==='advance')await t.advance(ms);else if(kind==='suspend')t.suspend();else if(kind==='resume')t.resume();else t.setWall(ms);operations.push({op:kind,ms,before,after:state()});};
 try{
  await op('advance',start);
  if(pause){await op('suspend');await op('advance',.05);await op('resume');await op('advance',.1);await op('suspend');await op('advance',.2);await op('resume');}
  await op('setWall',0);
  const before=state(),specs=[{id:'duration-a',kind:'duration',value:.1},{id:'duration-b',kind:'duration',value:.3},{id:'duration-c',kind:'duration',value:2}];
  if(profile!=='default')specs.push({id:'wall-a',kind:'wall',value:.2},{id:'wall-b',kind:'wall',value:.5},{id:'wall-c',kind:'wall',value:1.5});
  const pending=new Set(specs.map(x=>x.id)),events=[];
  for(const s of specs){const cb=()=>{events.push({id:s.id,pendingBefore:[...pending],at:state()});pending.delete(s.id);};if(s.kind==='duration')t.clock.after(s.value,cb);else t.clock.until(s.value,cb);}
  while(await t.next()){}
  assert.equal(pending.size,0);mixed.push({profile,start,pause,operations,before,specs,events,end:state()});
 }finally{t.close();}
}

const grouping=[];
async function grouped(profile,start,mode,extra,cancelDuration){
 const{t,state}=make(profile,{wall:0}),trace=[];try{
  await t.advance(start);t.setWall(1000);let cancel;
  const capture=id=>trace.push({id,...state()});
  cancel=t.clock.after(2,()=>capture('duration'));
  if(profile!=='default')t.clock.until(1001.5,()=>{capture('deadline');if(cancelDuration)cancel();});
  else t.clock.after(1,()=>{capture('first');if(cancelDuration)cancel();});
  if(extra){t.clock.after(0,()=>{});if(profile!=='default'){t.clock.until(1000.5,()=>{});t.clock.until(1001,()=>{});}else t.clock.after(.5,()=>{});}
  if(mode==='drain')await t.drain();else while(await t.next()){}
  const end=state();return{trace:trace.map(({waiting,...x})=>x),end};
 }finally{t.close();}
}
for(const profile of Object.keys(variants))for(const start of[0,2**53,2**60])for(const cancelDuration of[false,true]){
 const records=[];for(const mode of['drain','next'])for(const extra of[false,true])records.push({mode,extra,result:await grouped(profile,start,mode,extra,cancelDuration)});
 // A coarse Number source can make duration work immediate; extra wall work
 // can then extend the endpoint. Compare meaningful traces, and report rather
 // than suppress legitimate endpoint extensions beyond the shared horizon.
 const baseline=records[0].result;
 for(const r of records){assert.deepEqual(r.result.trace,baseline.trace);if(r.extra===false)assert.deepEqual(r.result.end,baseline.end);}
 const nonExtended=records.filter(r=>r.result.end.raw===baseline.end.raw);
 grouping.push({profile,start,cancelDuration,records,sharedTraceEqual:true,commonEndpointComparisons:nonExtended.length-1,extendedEndpoints:records.length-nonExtended.length});
}

const interrupted=[];
for(const profile of Object.keys(variants)){
 for(const kind of['throw','budget','suspend-advance','suspend-drain','close','reentrant','invalid','overflow','failed-admission','wall-rollback']){
  const{t,state}=make(profile,{wall:0,...(kind==='budget'?{maxSteps:1}:{})}),trace=[];let error,stopped,afterContinuation;
  try{
   if(kind==='throw'||kind==='budget'){
    t.clock.after(1,()=>{trace.push('first');if(kind==='throw')throw new Error('witness-throw');});t.clock.after(2,()=>trace.push('second'));
    try{await t.advance(5);}catch(e){error={name:e.name,message:e.message};}
    assert.ok(error);stopped=state();assert.equal(stopped.raw,1);assert.equal(stopped.waiting,1);await t.drain();afterContinuation=state();assert.deepEqual(trace,['first','second']);assert.equal(afterContinuation.raw,2);
   }else if(kind==='suspend-advance'||kind==='suspend-drain'){
    t.clock.after(1,()=>{trace.push('first');t.suspend();});t.clock.after(2,()=>trace.push('second'));
    if(kind==='suspend-advance')await t.advance(5);else await t.drain();stopped=state();assert.equal(stopped.active,1);assert.equal(stopped.waiting,1);assert.equal(stopped.raw,kind==='suspend-advance'?5:1);t.resume();await t.advance(1);afterContinuation=state();assert.deepEqual(trace,['first','second']);
   }else if(kind==='close'){
    t.clock.after(1,()=>{trace.push('first');t.close();});t.clock.after(2,()=>trace.push('second'));await t.advance(5);stopped=state();assert.equal(stopped.raw,5);assert.equal(stopped.waiting,0);assert.deepEqual(trace,['first']);assert.equal(await t.next(),false);afterContinuation=state();
   }else if(kind==='reentrant'){
    let rejection;t.clock.after(1,()=>{trace.push('first');rejection=t.advance(1).catch(e=>{error={name:e.name,message:e.message};});});t.clock.after(2,()=>trace.push('second'));await t.advance(5);await rejection;stopped=state();assert.equal(stopped.raw,5);assert.match(error.message,/already stepping/);assert.deepEqual(trace,['first','second']);await t.advance(1);afterContinuation=state();
   }else if(kind==='invalid'){
    await t.advance(.1);t.clock.after(1,()=>trace.push('later'));const before=state();const errors=[];for(const x of[-1,NaN,Infinity]){try{await t.advance(x);assert.fail('accepted invalid');}catch(e){errors.push(e.name);}}stopped=state();assert.deepEqual(stopped,before);assert.deepEqual(errors,['RangeError','RangeError','RangeError']);error=errors;await t.drain();afterContinuation=state();
   }else if(kind==='overflow'){
    await t.advance(Number.MAX_VALUE);const before=state();try{await t.advance(Number.MAX_VALUE);}catch(e){error={name:e.name,message:e.message};}assert.equal(error.name,'RangeError');stopped=state();assert.deepEqual(stopped,before);await t.advance(0);afterContinuation=state();assert.deepEqual(afterContinuation,stopped);
   }else if(kind==='failed-admission'){
    await t.advance(1);const before=state(),errors=[];for(const x of[NaN,Infinity]){try{t.clock.after(x,()=>{});}catch(e){errors.push(e.name);}}if(profile!=='default')try{t.clock.until(NaN,()=>{});}catch(e){errors.push(e.name);}await t.clock.sleep(Infinity).catch(e=>errors.push(e.name));stopped=state();assert.deepEqual(stopped,before);assert.ok(errors.every(x=>x==='RangeError'));error=errors;t.clock.after(1,()=>trace.push('valid'));await t.next();afterContinuation=state();
   }else if(kind==='wall-rollback'){
    t.setWall(1000);t.clock.now();if(profile!=='default')t.clock.until(1001,()=>trace.push('wall'));t.clock.after(2,()=>trace.push('duration'));await t.advance(.5);t.clock.now();t.setWall(0);stopped=state();assert.equal(stopped.wall,1000.5);await t.advance(2);afterContinuation=state();assert.deepEqual(trace,['duration']);if(profile!=='default'){assert.equal(afterContinuation.waiting,1);t.setWall(1001);await t.advance(0);assert.deepEqual(trace,['duration','wall']);}
   }
   await flush();interrupted.push({profile,kind,error,stopped,afterContinuation,trace,end:state()});
  }finally{t.close();}
 }
}
const script=fileURLToPath(import.meta.url),scriptSha256=createHash('sha256').update(await fs.readFile(script)).digest('hex');
const summary={revision,environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,utc:new Date().toISOString()},scriptSha256,counts:{boundaryHistories:cases.length,mixedHistories:mixed.length,groupingFamilies:grouping.length,groupingExecutions:grouping.reduce((n,x)=>n+x.records.length,0),interruptionCases:interrupted.length},scope:'Independent Fraction oracle validates recorded histories separately; exact coordinate captured through transparent existing source-adapter reader. Number private coordinate is not directly exposed: checked by raw/wall/active projections plus continuation, and duration boundaries by raw predecessor certificates. No wall jump is inserted between grouped delivery opportunities.'};
await fs.mkdir(out,{recursive:true});for(const[name,data]of Object.entries({summary,boundaries:cases,mixed,grouping,interrupted}))await fs.writeFile(path.join(out,name+'.json'),stringify(data));console.log(stringify(summary));
