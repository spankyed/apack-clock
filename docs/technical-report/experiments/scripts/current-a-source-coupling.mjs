// v3.5 functional refresh. Method unchanged; target revision explicitly updated.
// Node >=24. Direct imports from the pinned, unchanged checkout.
// node experiments/scripts/current-a-source-coupling.mjs CHECKOUT OUTPUT_DIR
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const repo=path.resolve(process.argv[2]), out=path.resolve(process.argv[3]);
const revision=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(revision,'82bd825ee63f9f72c7a0f692b3aab0563c77f481');
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'');
const load=p=>import(pathToFileURL(path.join(repo,p)).href);
const {ClockController}=await load('src/exact-clock/clock.ts');
const {exactMonotonicSources}=await load('src/exact-clock/exact.ts');
const variants={default:(await load('src/testing.ts')).TestClock,deadline:(await load('src/deadline-clock/testing.ts')).TestClock,exact:(await load('src/exact-clock/testing.ts')).TestClock};
const embeddingSamples=new Map();
// Independent of the library's bit-field decoder. The full radix-2 string is
// exact for finite binary64 inputs; Python as_integer_ratio validates every
// distinct sample recorded below, not merely selected examples.
function E(x){
 assert.ok(Number.isFinite(x));
 const s=Math.abs(x).toString(2), [a,b='']=s.split('.');
 const n=BigInt('0b'+a+b)<<BigInt(1074-b.length);
 const result=x<0?-n:n;
 embeddingSamples.set(Object.is(x,-0)?'-0':String(x),result.toString());
 return result;
}
const stringify=x=>JSON.stringify(x,(_k,v)=>typeof v==='bigint'?v.toString():typeof v==='number'&&!Number.isFinite(v)?String(v):v,2)+'\n';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function rng(seed){let x=seed>>>0;return n=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)%n;};}
function actions(seed){
 const r=rng(seed), ds=[0,.01,.05,.1,.2,.3,.5,1,2,8], result=[
  {op:'after',d:.3},{op:'after',d:0},{op:'sleep',d:50},{op:'until',d:.2},
  {op:'deliver'}, {op:'sample',d:.05,w:.05},{op:'deliver'},
  {op:'suspend'},{op:'sample',d:.1,w:.1},{op:'resume'},
  {op:'suspend'},{op:'resume'},{op:'sample',d:10,w:10},{op:'deliver'},
  {op:'stale',pick:0},{op:'turns'},
 ];
 const kinds=['after','sleep','until','cancel','abort','sample','observe','deliver','stale','suspend','resume','turns'];
 for(let i=0;i<120;i++){const op=kinds[r(kinds.length)];result.push({op,d:ds[r(ds.length)],w:ds[r(ds.length)]*(r(3)===0?-1:1),pick:r(1000)});}
 result.push({op:'resume'},{op:'sample',d:100,w:100},{op:'deliver'},{op:'turns'},
  {op:'sleep',d:1000},{op:'after',d:1000},{op:'until',d:1000},
  ...(seed%2?[{op:'abortAll'},{op:'close'}]:[{op:'close'},{op:'abortAll'}]),
  {op:'stale',pick:2},{op:'turns'},{op:'invalid'},{op:'observe'});
 return result;
}
function makeHost(adapter){
 let raw=0,wall=1000,nextTimer=0,nextTurn=0,peak=0;
 const live=new Map(),all=[],turns=[],events=[],checkpoints=[],settlements=[],cancels=new Map(),aborters=new Map();
 const log=(kind,data={})=>events.push({kind,...data});
 const read=()=>{log('mono-read',{raw});return adapter?E(raw):raw;};
 const mono=adapter?()=>raw:read;
 if(adapter)exactMonotonicSources.set(mono,read);
 const c=new ClockController({monotonic:mono,wall:()=>{log('wall-read',{wall});return wall;},
  timer:(ms,run)=>{const t={id:++nextTimer,ms,at:raw,run};live.set(t.id,t);all.push(t);peak=Math.max(peak,live.size);assert.ok(live.size<=1);log('timer-register',{id:t.id,ms,raw});return()=>{const removed=live.delete(t.id);log('timer-cancel',{id:t.id,removed,raw});};},
  turn:run=>{const id=++nextTurn;turns.push({id,run});log('turn-register',{id,raw});}
 });
 const cl=c.clock;
 const cb=(id,nested=false)=>()=>{log('callback',{id,raw,active:cl.monotonic()});if(nested){const child=id+'n';cancels.set(child,cl.after(.05,cb(child)));log('callback-register',{id:child});}};
 const turn=()=>{let n=0;while(turns.length){assert.ok(++n<1000);const t=turns.shift();log('turn-deliver',{id:t.id,raw});t.run();}};
 const pick=(map,index)=>[...map.values()][index%map.size];
 async function step(a,i){
  log('action',{i,...a});
  try{switch(a.op){
   case 'after':cancels.set('a'+i,cl.after(a.d,cb('a'+i,i%7===0)));break;
   case 'until':cancels.set('u'+i,cl.until(cl.now()+a.d,cb('u'+i)));break;
   case 'sleep':{const ac=new AbortController();aborters.set(i,ac);cl.sleep(a.d,{signal:ac.signal}).then(()=>{settlements.push({id:i,result:'fulfilled'});log('sleep-fulfilled',{id:i});},e=>{settlements.push({id:i,result:'rejected',name:e?.name,reason:typeof e==='string'?e:undefined});log('sleep-rejected',{id:i,name:e?.name,reason:typeof e==='string'?e:undefined});});break;}
   case 'cancel':{const x=pick(cancels,a.pick);log('user-cancel',{present:!!x});x?.();break;}
   case 'abort':{const ac=pick(aborters,a.pick);log('user-abort',{present:!!ac});ac?.abort('abort-'+i);break;}
   case 'abortAll':for(const ac of aborters.values())ac.abort('closing-abort');break;
   case 'sample':raw+=a.d;wall+=a.w;assert.ok(Number.isFinite(raw));break;
   case 'observe':cl.now();cl.monotonic();break;
   case 'deliver':{const t=live.values().next().value;if(t){live.delete(t.id);log('timer-deliver',{id:t.id,raw,classification:raw<t.at+t.ms?'early':raw>t.at+t.ms?'late':'nominal'});t.run();}else log('no-timer');break;}
   case 'stale':{const t=all[(a.pick??0)%all.length];if(t&&!live.has(t.id)){log('timer-stale',{id:t.id,raw});t.run();}break;}
   case 'turns':turn();break;
   case 'suspend':c.suspend();break;
   case 'resume':c.resume();break;
   case 'close':c.close();break;
   case 'invalid':try{cl.after(NaN,cb('invalid'));assert.fail('accepted invalid after');}catch(e){log('expected-error',{name:e.name});}break;
  }}catch(e){log('action-error',{name:e.name,message:e.message});throw e;}
  await flush();
  // Explicitly coupled public observations, not passive instrumentation.
  checkpoints.push({i,raw,active:cl.monotonic(),wall:cl.now(),waiting:c.waiting(),timers:[...live.values()].map(({id,ms,at})=>({id,ms,at})),turns:turns.map(t=>t.id),settlements:settlements.length});
 }
 return{step,done(){c.close();turn();assert.equal(c.waiting(),0);assert.equal(live.size,0);assert.equal(new Set(settlements.map(x=>x.id)).size,settlements.length);return{events,checkpoints,settlements,peakLiveTimers:peak,finalLiveTimers:live.size,finalQueuedTurns:turns.length,finalWaiting:c.waiting()};}};
}
const histories=[],coverage={},mismatches=[];
for(let seed=1;seed<=64;seed++){
 const ops=actions(0x9e3779b9^seed),runs=[];
 for(const adapter of[false,true]){const h=makeHost(adapter);for(let i=0;i<ops.length;i++)await h.step(ops[i],i);runs.push(h.done());}
 try{assert.deepEqual(runs[0],runs[1]);}catch(e){mismatches.push({seed,message:e.message});}
 for(const e of runs[0].events){coverage[e.kind]=(coverage[e.kind]??0)+1;if(e.classification)coverage[e.classification]=(coverage[e.classification]??0)+1;}
 histories.push({seed:0x9e3779b9^seed,operations:ops,result:runs[0],pairedEqual:mismatches.length===0});
}
assert.equal(mismatches.length,0);

// A2 common fragment: bounded nonnegative integer increments/durations, wall
// samples and elapsed totals <=100000. Every addition/subtraction, pause anchor,
// and due value lies in the exactly representable safe integer interval.
// TestClock supplies ideal servicing opportunities; concrete host timer plans
// are deliberately not required to match across profiles.
async function common(C,seed){
 const t=new C({wall:1000}),trace=[],checkpoints=[],cancel=new Map(),abs=new Map();
 let id=0;
 const record=label=>checkpoints.push({label,elapsed:t.elapsed(),active:t.clock.monotonic(),wall:t.clock.now(),waiting:t.waiting(),trace:trace.length});
 const r=rng(seed),kinds=['after','sleep','cancel','abort','advance','pause','observe'];
 try{
  for(let i=0;i<90;i++){
   const op=kinds[r(kinds.length)],d=r(9),label=i+':'+op;
   if(op==='after'){const n=id++;cancel.set(n,t.clock.after(d,()=>{trace.push(['callback',n,t.clock.monotonic()]);if(n%7===0){const m=id++;cancel.set(m,t.clock.after(2,()=>trace.push(['nested',m,t.clock.monotonic()])));}}));}
   else if(op==='sleep'){const n=id++,ac=new AbortController();abs.set(n,ac);t.clock.sleep(d,{signal:ac.signal}).then(()=>trace.push(['sleep',n,t.clock.monotonic()]),e=>trace.push(['rejected',n,typeof e==='string'?e:e.name]));}
   else if(op==='cancel'){const x=[...cancel.values()][r(Math.max(cancel.size,1))];x?.();}
   else if(op==='abort'){const ac=[...abs.values()][r(Math.max(abs.size,1))];ac?.abort('aborted');}
   else if(op==='advance')await t.advance(d);
   else if(op==='pause'){t.suspend();await t.advance(d);t.resume();}
   else {t.clock.now();t.clock.monotonic();}
   await flush();record(label);
  }
  await t.drain();record('drained');t.clock.sleep(1000).catch(e=>trace.push(['close-rejected',e.name]));t.close();await flush();record('closed');
  assert.equal(t.waiting(),0);return{trace,checkpoints};
 }finally{t.close();}
}
const commonHistories=[];
for(let seed=1;seed<=32;seed++){
 const results={};for(const[name,C]of Object.entries(variants))results[name]=await common(C,0xc0ffee^seed);
 assert.deepEqual(results.default,results.deadline);assert.deepEqual(results.default,results.exact);
 commonHistories.push({seed:0xc0ffee^seed,pairedEqual:true,result:results.default});
}

// Required intentional divergence controls, independent source embeddings.
const negatives={};
for(const[name,C]of Object.entries(variants)){
 const t=new C();try{const trace=[];let cancel=()=>{};t.clock.after(.1+.2,()=>{trace.push('compound');cancel();});t.clock.after(.1,()=>{cancel=t.clock.after(.2,()=>trace.push('nested'));});await t.drain();negatives[name]={compoundNested:trace};}finally{t.close();}
}
assert.deepEqual(negatives.default.compoundNested,['compound']);assert.deepEqual(negatives.deadline.compoundNested,['compound']);assert.deepEqual(negatives.exact.compoundNested,['nested','compound']);
const sourceCases=[];
for(const rich of[false,true]){
 let raw=2**53,coordinate=E(raw),timer;const turns=[];
 const monotonic=()=>raw;if(rich)exactMonotonicSources.set(monotonic,()=>coordinate);
 const c=new ClockController({monotonic,wall:()=>1000,timer:(_ms,run)=>{timer=run;return()=>{if(timer===run)timer=undefined;};},turn:run=>turns.push(run)});
 let fired=false;c.clock.after(.25,()=>fired=true);coordinate+=E(.25);const run=timer;timer=undefined;run?.();while(turns.length)turns.shift()();
 sourceCases.push({rich,active:c.clock.monotonic(),fired,waiting:c.waiting()});c.close();
}
assert.equal(sourceCases[0].active,sourceCases[1].active);assert.equal(sourceCases[0].fired,false);assert.equal(sourceCases[1].fired,true);
negatives.richerSource=sourceCases;
const equalSamples=[];
for(const name of['deadline','exact']){
 const {ClockController:C}=await load(`src/${name==='exact'?'exact-clock':'deadline-clock'}/clock.ts`);let raw=0,timer;const turns=[];
 const c=new C({monotonic:()=>raw,wall:()=>1000,timer:(_ms,run)=>{timer=run;return()=>{if(timer===run)timer=undefined;};},turn:run=>turns.push(run)});
 let fired=false;c.clock.after(.16000000000000003,()=>fired=true);raw=.01;c.suspend();raw=.05;c.resume();raw=.2;const run=timer;timer=undefined;run?.();while(turns.length)turns.shift()();equalSamples.push({name,active:c.clock.monotonic(),fired,waiting:c.waiting()});c.close();
}
assert.equal(equalSamples[0].fired,true);assert.equal(equalSamples[1].fired,false);negatives.equalNumberSamples=equalSamples;
negatives.relativeWall=[];
for(const name of['deadline','exact']){const t=new variants[name]({wall:1});try{const trace=[],target=t.clock.now()+.1;t.clock.until(target,()=>trace.push('wall'));t.clock.after(.1,()=>trace.push('duration'));await t.advance(.1);const result={name,target,now:t.clock.now(),elapsed:t.elapsed(),waiting:t.waiting(),trace};assert.deepEqual(trace,['duration']);assert.equal(result.waiting,1);negatives.relativeWall.push(result);}finally{t.close();}}

const script=fileURLToPath(import.meta.url),hash=async p=>createHash('sha256').update(await fs.readFile(p)).digest('hex');
const summary={revision,environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,utc:new Date().toISOString()},scriptSha256:await hash(script),
 A1:{histories:histories.length,executions:histories.length*2,totalCoupledCheckpoints:histories.reduce((n,x)=>n+x.operations.length,0),mismatches,coverage,peakLiveTimers:Math.max(...histories.map(x=>x.result.peakLiveTimers))},
 A2:{histories:commonHistories.length,executions:commonHistories.length*3,totalCheckpointsAcrossHistoriesPerProfile:commonHistories.reduce((n,x)=>n+x.result.checkpoints.length,0),mismatches:0},
 independentEmbeddingSamples:embeddingSamples.size,negatives,
 scope:{A1:'Exact controller compared under ordinary Number reader and independent exact embeddings of identical samples. Explicit observation positions and deferred host notifications coupled; complete trace equality includes all source reads, timer/turn requests, dispatches, cancellation, Promise settlements, observations and ownership.',A2:'Bounded integer duration-only fragment under ideal TestClock delivery, all cumulative values and intermediate arithmetic below 100000. Consumer trace and explicit public observations compared, not concrete host timer plans.',limitations:'Finite generated histories, not unrestricted equivalence. No reader-side reentry, source exceptions, endless callbacks or microtasks, performance claim, ticket exhaustion, arbitrary real host scheduler behavior, or source precision beyond the declared relation.'}};
await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'summary.json'),stringify(summary));await fs.writeFile(path.join(out,'a1-histories.json'),stringify(histories));await fs.writeFile(path.join(out,'a2-histories.json'),stringify(commonHistories));await fs.writeFile(path.join(out,'independent-embeddings.json'),stringify([...embeddingSamples].map(([number,units])=>({number,units}))));
console.log(stringify(summary));
