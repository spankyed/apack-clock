/** F child-process timing study. node --expose-gc experiments/scripts/f-costs.mjs CHECKOUT OUT PROCESS_INDEX [--smoke]
 * Does not benchmark imports and does not subtract timing/loop/result-consumption overhead.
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
const repo=resolve(repoArg),out=resolve(outArg),processIndex=Number(pidArg??0);
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'',`Modified src/ files in ${repo}; use a clean checkout.`);
const kernel=await import(pathToFileURL(resolve(repo,'src/exact-clock/exact.ts'))),mods={},drivers={};
for(const p of ['default','deadline','exact']){mods[p]=await import(pathToFileURL(resolve(repo,'src',p==='default'?'':`${p}-clock`,'clock.ts')));drivers[p]=await import(pathToFileURL(resolve(repo,'src',p==='default'?'':`${p}-clock`,'testing.ts')));}
const {floatToExact:E,exactToFloat:RN,exactToFloor:RD,exactMonotonicSources}=kernel;
const config={warmups:smoke?0:2,repetitions:smoke?1:5,componentIterations:smoke?1000:100000,sourceReadIterations:smoke?1000:50000,queueSizes:smoke?[128]:[128,4096,32768],driverCounts:smoke?[16]:[128,1024],gcBeforeSample:!!global.gc};
const magnitudes={subnormal:{base:Number.MIN_VALUE,step:Number.MIN_VALUE},ordinary:{base:.125,step:1/1024},epoch:{base:1700000000000,step:1/256},coarse:{base:2**53,step:2},huge:{base:2**900,step:2**848}};
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
let opaqueSink;
function measure(fn){const start=performance.now();opaqueSink=fn();return {ms:performance.now()-start,checksum:typeof opaqueSink==='bigint'?opaqueSink.toString():opaqueSink};}
const definitions=[];
function add(id,group,params,make){definitions.push({id,group,params,make});}
for(const [m,{base,step}] of Object.entries(magnitudes))for(const pattern of ['repeated','changing']){
  const xs=Array.from({length:256},(_,i)=>base+(pattern==='repeated'?0:i)*step),es=xs.map(E);
  add(`embed/${m}/${pattern}`,'embedding',{magnitude:m,pattern,inputUnit:'binary64 ms',iterations:config.componentIterations},()=>()=>{let sum=0;for(let i=0;i<config.componentIterations;i++)sum+=Number(E(xs[i&255])&1n);return sum;});
  for(const [projection,fn] of [['nearest',RN],['floor',RD]]){
    const zs=es.map(v=>v+(m==='subnormal'?0n:1n));
    add(`project-${projection}/${m}/${pattern}`,'projection',{magnitude:m,pattern,projection,inexactInput:m!=='subnormal',iterations:config.componentIterations},()=>()=>{let sum=0;for(let i=0;i<config.componentIterations;i++)sum+=fn(zs[i&255]);assert.ok(Number.isFinite(sum));return sum;});
  }
}
const arithmeticCases=[['subnormal','subnormal'],['ordinary','ordinary'],['ordinary','subnormal'],['epoch','ordinary'],['huge','ordinary'],['huge','subnormal']];
for(const [left,right] of arithmeticCases){
  const a=magnitudes[left],b=magnitudes[right],xs=Array.from({length:256},(_,i)=>a.base+i*a.step),ys=Array.from({length:256},(_,i)=>b.base+(255-i)*b.step),xe=xs.map(E),ye=ys.map(E);
  for(const op of ['add','subtract','compare']){
    const bf=op==='add'?(a,b)=>a+b:op==='subtract'?(a,b)=>a-b:(a,b)=>a<b?1n:0n;
    const nf=op==='add'?(a,b)=>a+b:op==='subtract'?(a,b)=>a-b:(a,b)=>a<b?1:0;
    add(`bigint-${op}/${left}/${right}`,'arithmetic',{representation:'universal-unit BigInt',operation:op,left,right,leftBits:xe[0].toString(2).length,rightBits:ye[0].toString(2).length,iterations:config.componentIterations},()=>()=>{let sum=0;for(let i=0;i<config.componentIterations;i++)sum+=Number(bf(xe[i&255],ye[i&255])&1n);return sum;});
    add(`number-${op}/${left}/${right}`,'arithmetic',{representation:'Number control',operation:op,left,right,iterations:config.componentIterations},()=>()=>{let sum=0;for(let i=0;i<config.componentIterations;i++)sum+=nf(xs[i&255],ys[i&255]);assert.ok(Number.isFinite(sum));return sum;});
  }
}
function controlled(profile,numberSource,exactSource){let timer,head=0;const turns=[];const counts={arms:0,cancellations:0,turns:0,monotonicReads:0};
  const mono=()=>{counts.monotonicReads++;return numberSource();};if(exactSource)exactMonotonicSources.set(mono,()=>{counts.monotonicReads++;return exactSource();});
  const c=new mods[profile].ClockController({monotonic:mono,wall:()=>1000,timer:(_ms,run)=>{const t={run};timer=t;counts.arms++;return()=>{counts.cancellations++;if(timer===t)timer=undefined;};},turn:run=>{turns.push(run);counts.turns++;}});
  return {c,counts,service:()=>{if(timer){const t=timer;timer=undefined;t.run();}while(head<turns.length)turns[head++]();},close:()=>{c.close();assert.equal(timer,undefined);}};
}
for(const [m,{base,step}] of Object.entries(magnitudes))for(const pattern of ['repeated','changing'])for(const [profile,source] of [['default','number'],['deadline','number'],['exact','number'],['exact','exact-same-information']]){
  add(`source/${profile}/${source}/${m}/${pattern}`,'source-and-public-observation',{profile,source,magnitude:m,pattern,iterations:config.sourceReadIterations},()=>{
    const xs=Array.from({length:config.sourceReadIterations},(_,i)=>base+(pattern==='repeated'?0:i)*step),zs=source==='number'?null:xs.map(E);let index=0;
    const w=controlled(profile,()=>xs[index],zs?()=>zs[index]:undefined);
    return {run:()=>{let sum=0;for(index=0;index<xs.length;index++)sum+=w.c.clock.monotonic();index=xs.length-1;assert.ok(Number.isFinite(sum));return sum;},done:()=>{w.close();},counts:w.counts};
  });
}
for(const profile of ['default','deadline','exact'])for(const pattern of ['repeated','changing']){
  add(`wall-read/${profile}/${pattern}`,'wall-observation-cache',{profile,pattern,magnitude:'epoch',iterations:config.sourceReadIterations},()=>{
    let index=0,reads=0;const c=new mods[profile].ClockController({monotonic:()=>0,wall:()=>{reads++;return 1700000000000+(pattern==='repeated'?0:index)/256;},timer:()=>{throw Error('no work');},turn:()=>{throw Error('no work');}});
    return {run:()=>{let sum=0;for(index=0;index<config.sourceReadIterations;index++)sum+=c.clock.now();assert.equal(reads,config.sourceReadIterations);return sum;},done:()=>c.close()};
  });
}
for(const profile of ['default','deadline','exact'])for(const n of config.queueSizes){
  add(`queue/register-cancel/${profile}/${n}`,'controller-queue',{profile,n,operation:'register n, cancel alternate entries',iterations:n},()=>{
    const w=controlled(profile,()=>0),handles=[],noop=()=>{};
    return {run:()=>{for(let i=0;i<n;i++)handles.push(w.c.clock.after(1000+(i%997)/8,noop));for(let i=0;i<n;i+=2)handles[i]();return w.c.waiting();},done:()=>{assert.equal(w.c.waiting(),Math.floor(n/2));w.close();},counts:w.counts};
  });
  add(`queue/dispatch/${profile}/${n}`,'controller-queue',{profile,n,operation:'dispatch n pre-registered due callbacks',iterations:n},()=>{
    let raw=0,ran=0;const w=controlled(profile,()=>raw);for(let i=0;i<n;i++)w.c.clock.after(1,()=>{ran++;});raw=1;
    return {run:()=>{w.service();return ran;},done:()=>{assert.equal(ran,n);assert.equal(w.c.waiting(),0);w.close();},counts:w.counts};
  });
}
for(const profile of ['default','deadline','exact'])for(const n of config.driverCounts){
  add(`driver/drain/${profile}/${n}`,'integrated-virtual-driver',{profile,n,operation:'drain pre-registered callbacks with distinct fractional due times',iterations:n},()=>{
    const t=new drivers[profile].TestClock({maxSteps:n+1});let ran=0;for(let i=0;i<n;i++)t.clock.after(.25+i/64,()=>{ran++;});
    return {run:async()=>{await t.drain();return ran;},done:()=>{assert.equal(ran,n);assert.equal(t.waiting(),0);t.close();}};
  });
}
for(const profile of ['default','deadline','exact'])for(const n of (smoke?[20]:[1000,5000])){
  add(`mixed-timeouts/${profile}/${n}`,'application-shaped-controller',{profile,n,operation:'request timeouts, 80% reply cancellation, remaining timeouts and retry backoffs',iterations:n},()=>{
    let raw=0,timeouts=0,retries=0;const w=controlled(profile,()=>raw),handles=[];
    return {run:()=>{for(let i=0;i<n;i++)handles.push(w.c.clock.after(50,()=>{timeouts++;w.c.clock.after(10,()=>{retries++;});}));for(let i=0;i<n;i++)if(i%5!==0)handles[i]();raw=50;w.service();raw=60;w.service();return timeouts+retries;},done:()=>{assert.equal(timeouts,n/5);assert.equal(retries,n/5);assert.equal(w.c.waiting(),0);w.close();},counts:w.counts};
  });
}
const offset=Math.floor(definitions.length*(processIndex%3)/3),ordered=definitions.slice(offset).concat(definitions.slice(0,offset)),samples=[];
for(const d of ordered){const measured=[];for(let i=-config.warmups;i<config.repetitions;i++){
  const fixture=d.make(),fn=typeof fixture==='function'?fixture:fixture.run;global.gc?.();
  let result;if(d.group==='integrated-virtual-driver'){const start=performance.now();opaqueSink=await fn();result={ms:performance.now()-start,checksum:opaqueSink};}else result=measure(fn);
  fixture.done?.();if(i>=0)measured.push({...result,...(fixture.counts?{counts:fixture.counts}:{})});
}samples.push({id:d.id,group:d.group,params:d.params,measured});}
const evidence={experiment:'F',processIndex,revision:execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),scriptSha256:sha(fileURLToPath(import.meta.url)),kernelSha256:sha(resolve(repo,'src/exact-clock/exact.ts')),
  environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemory:totalmem(),utc:new Date().toISOString()},config,
  method:'Fresh process samples. Precomputed operands and source arrays, fixture construction, imports, GC, and cleanup excluded. Source inputs never decrease within a run. Exact source adapter supplies E(the same Number values), not additional temporal information. Component loops include array indexing and result consumption; no overhead subtraction or claims of instruction-level cost. BigInt arithmetic/embedding consume low result bits; Number controls consume numeric results, so controls are contextual rather than directly subtractable. Driver drain includes native Promise/turn-barrier and controller work; event selection is not publicly isolated. Queue registration includes registration and cancellation; dispatch setup is excluded.',samples};
mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({experiment:'F',processIndex,points:samples.length,measurements:samples.length*config.repetitions,smoke}));
