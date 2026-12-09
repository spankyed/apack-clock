// Independent, bounded common-contract comparison; no globals are replaced.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const EXPECTED_CLOCK_COMMIT='eaf482aba9478f06b5d1dfe776031f4682aa3807';
const EXPECTED_ORDERINGS_COMMIT='625ed74e77a7a8bb56bd87fdca8a1590a1be3f64';
const EXPECTED_SINON_VERSION='15.5.0';
const DECLARED_SINON_RELEASE_COMMIT='98201ac58e7ee89b7d0bb2c6617c4ec711f64db9';
const requireEnv=name=>{const v=process.env[name];if(!v)throw new Error(`Missing required environment variable ${name}. Set APACK_CLOCK_ROOT, APACK_ORDERINGS_ROOT, SINON_ROOT, and APACK_E_DESCRIPTOR (optional: APACK_E_OUT).`);return path.resolve(v)};
const verifyGitCheckout=(label,root,expected)=>{
 const actual=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 assert.equal(actual,expected,`${label} checkout at ${root} is at ${actual}, expected ${expected}`);
 const dirty=execFileSync('git',['-C',root,'diff','HEAD','--','src'],{encoding:'utf8'}).trim();
 assert.equal(dirty,'',`${label} checkout at ${root} has modified src/ files`);
 return actual;
};
const clockRoot=requireEnv('APACK_CLOCK_ROOT');
const orderingsRoot=requireEnv('APACK_ORDERINGS_ROOT');
const clockCommit=verifyGitCheckout('apack-clock',clockRoot,EXPECTED_CLOCK_COMMIT);
const orderingsCommit=verifyGitCheckout('apack-orderings',orderingsRoot,EXPECTED_ORDERINGS_COMMIT);
const clockProfiles=await Promise.all([
 ['@apackdev/clock','src/testing.ts'],
 ['@apackdev/clock/deadline-clock','src/deadline-clock/testing.ts'],
 ['@apackdev/clock/exact-clock','src/exact-clock/testing.ts'],
].map(async([name,entry])=>[name,(await import(pathToFileURL(path.join(clockRoot,entry)))).TestClock]));
const {replay}=await import(pathToFileURL(path.join(orderingsRoot,'src/index.ts')));
const sinonRoot=requireEnv('SINON_ROOT');
const sinonPkgPath=path.join(sinonRoot,'node_modules/@sinonjs/fake-timers/package.json');
const sinonPkg=JSON.parse(fs.readFileSync(sinonPkgPath,'utf8'));
assert.equal(sinonPkg.name,'@sinonjs/fake-timers',`Unexpected package at ${sinonPkgPath}: ${sinonPkg.name}`);
assert.equal(sinonPkg.version,EXPECTED_SINON_VERSION,`Installed @sinonjs/fake-timers version is ${sinonPkg.version}, expected ${EXPECTED_SINON_VERSION}`);
const {default:FakeTimers}=await import(pathToFileURL(path.join(sinonRoot,'node_modules/@sinonjs/fake-timers/src/fake-timers-src.js')));
const out=path.resolve(process.env.APACK_E_OUT??fileURLToPath(new URL('../results/baseline/evidence/E',import.meta.url)));
const descriptorPath=path.resolve(process.env.APACK_E_DESCRIPTOR??path.join(out,'contract-descriptor.md'));
if(!fs.existsSync(descriptorPath))throw new Error(`Missing Study E contract descriptor at ${descriptorPath}; set APACK_E_DESCRIPTOR to the archived evidence/E/contract-descriptor.md.`);
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const descriptorHash=hash(descriptorPath);
const seedBase=0x5eeda11;
function program(seed) {
 let s=(seed+seedBase)>>>0;const rand=n=>{s^=s<<13;s^=s>>>17;s^=s<<5;return(s>>>0)%n};
 const n=3+rand(6),roots=[];
 for(let i=0;i<n;i++) {
  const id='r'+i,delay=seed%4===0&&i<2?10:1+rand(40),children=[];
  if(i%2===0)children.push({id:id+'.s',delay:1+rand(10),microtask:false});
  if(i%3===0)children.push({id:id+'.p',delay:1+rand(10),microtask:true});
  roots.push({id,delay,children,...(rand(3)===0?{cancel:'r'+rand(n)}:{})});
 }
 return {seed,roots,initialCancels:roots.filter((_,i)=>seed%4===1&&i===0||rand(6)===0).map(x=>x.id),horizon:50};
}
function reference(p,fault) {
 let time=0,ticket=0;const q=[],trace=[];const byId=new Map();
 function add(n){const x={...n,due:time+n.delay,ticket:ticket++,live:true};q.push(x);byId.set(n.id,x)}
 for(const n of p.roots)add(n);
 const cancel=id=>{if(fault!=='ignore-cancellation'&&byId.has(id))byId.get(id).live=false};
 p.initialCancels.forEach(cancel);
 while(true){
  const live=q.filter(x=>x.live&&x.due<=p.horizon).sort((a,b)=>a.due-b.due+(a.due===b.due?(fault==='reverse-ties'?b.ticket-a.ticket:a.ticket-b.ticket):0));
  if(!live.length)break;const x=live[0];x.live=false;time=x.due;trace.push({id:x.id,now:time,monotonic:time});
  if(x.cancel)cancel(x.cancel);
  if(fault!=='omit-children')for(const c of [...(x.children??[])].sort((a,b)=>Number(a.microtask)-Number(b.microtask)))add(c);
 }
 return trace;
}
function setup(clock,p) {
 const trace=[],cancel=new Map();
 function add(n){cancel.set(n.id,clock.after(n.delay,()=>{
  trace.push({id:n.id,now:clock.now(),monotonic:clock.monotonic()});
  if(n.cancel)cancel.get(n.cancel)?.();
  for(const c of n.children??[])if(c.microtask)Promise.resolve().then(()=>add(c));else add(c);
 }));}
 p.roots.forEach(add);for(const id of p.initialCancels){cancel.get(id)();cancel.get(id)();}
 return trace;
}
const plans=Array.from({length:128},(_,i)=>program(i));
const coverage={programs:plans.length,roots:0,initialCancellations:0,synchronousChildDeclarations:0,promiseChildDeclarations:0,reentrantCancellationDeclarations:0,programsWithInitialTies:0,dispatchedByReference:0};
const runs=[];
for(const p of plans) {
 const expected=reference(p);coverage.roots+=p.roots.length;coverage.initialCancellations+=p.initialCancels.length;coverage.dispatchedByReference+=expected.length;
 coverage.programsWithInitialTies+=Number(new Set(p.roots.map(x=>x.delay)).size<p.roots.length);
 for(const n of p.roots){coverage.reentrantCancellationDeclarations+=Number(Boolean(n.cancel));for(const c of n.children)coverage[c.microtask?'promiseChildDeclarations':'synchronousChildDeclarations']++;}
 const observed={};
 for(const [name,TC] of clockProfiles){const t=new TC({wall:0});const trace=setup(t.clock,p);await t.advance(p.horizon);assert.deepEqual(trace,expected,`${name},seed${p.seed}`);assert.equal(t.waiting(),0);observed[name]={trace,remaining:t.waiting(),finalEndpoint:t.elapsed()};t.close();}
 const sinon=FakeTimers.createClock(0);const adapter={now:()=>sinon.now,monotonic:()=>sinon.performance.now(),after(d,f){const h=sinon.setTimeout(f,d);return()=>sinon.clearTimeout(h)}};
 const tr=setup(adapter,p);await sinon.tickAsync(p.horizon);assert.deepEqual(tr,expected,`Sinon,seed${p.seed}`);assert.equal(sinon.countTimers(),0);observed.sinon={trace:tr,remaining:sinon.countTimers(),finalEndpoint:sinon.now};
 let orderTrace,remaining;const played=await replay(schedule=>{orderTrace=setup(schedule.clock,p);return()=>{assert.deepEqual(orderTrace,expected,`orderings,seed${p.seed}`);remaining=schedule.clockControl.waiting();assert.equal(remaining,0)}},[]);
 assert(!('error'in played),`orderings seed${p.seed}: ${played.error}`);observed.orderings={trace:orderTrace,taken:played.taken,remaining};
 runs.push({program:p,expected,observed});
}
// Source-compatible policy differences are observations, not failure counts.
const characterize=[];
async function eventCase(name,register) {
 const result={name};
 for(const [profile,TC] of clockProfiles){const t=new TC({wall:0}),trace=[];register(t.clock,(id)=>trace.push({id,t:t.clock.monotonic()}));await t.drain();result[profile]=trace;t.close();}
 let trace=[];const rr=await replay(s=>{register(s.clock,id=>trace.push({id,t:s.clock.monotonic()}));return()=>{}},[]);assert(!rr.error);result.orderings=trace;
 const f=FakeTimers.createClock(0);trace=[];register({now:()=>f.now,monotonic:()=>f.performance.now(),after(d,cb){const h=f.setTimeout(cb,d);return()=>f.clearTimeout(h)}},id=>trace.push({id,t:f.performance.now()}));await f.runAllAsync();result.sinon=trace;
 characterize.push(result);
}
await eventCase('fractional-half-ms',(c,log)=>c.after(.5,()=>log('half')));
await eventCase('nested-zero',(c,log)=>c.after(1,()=>{log('parent');c.after(0,()=>log('child'))}));
await eventCase('pre-rounded-compound-vs-nested',(c,log)=>{let cancel=c.after(.1+.2,()=>log('compound'));c.after(.1,()=>c.after(.2,()=>{log('nested');cancel()}))});
const endpoint=[];
for(const [profile,TC] of clockProfiles){const t=new TC({wall:0});let fired=false;t.clock.after(5,()=>{fired=true});await t.advance(4);assert(!fired);await t.advance(1);assert(fired);endpoint.push({profile,before:false,at:true});t.close();}
{const f=FakeTimers.createClock(0);let fired=false;f.setTimeout(()=>{fired=true},5);await f.tickAsync(4);assert(!fired);await f.tickAsync(1);assert(fired);endpoint.push({profile:'sinon',before:false,at:true});}
const wall=[];
for(const [profile,TC] of clockProfiles){const t=new TC({wall:100});const a=t.clock.now();t.setWall(50);wall.push({profile,before:a,after:t.clock.now()});t.close();}
{const f=FakeTimers.createClock(100);let fired=false;f.setTimeout(()=>{fired=true},5);f.setSystemTime(50);const atSet={now:f.now,monotonic:f.performance.now(),fired};await f.tickAsync(5);wall.push({profile:'sinon',before:100,atSet,afterTick:{now:f.now,monotonic:f.performance.now(),fired}});}
const admissions=[];
for(const value of [NaN,Infinity,2**31,.5]){
 const row={input:String(value)};
 for(const [profile,TC] of clockProfiles){const t=new TC({wall:0});try{t.clock.after(value,()=>{});row[profile]='accepted';}catch(e){row[profile]=e.name;}t.close();}
 const f=FakeTimers.createClock(0);let when;try{f.setTimeout(()=>{when=f.now},value);await f.runAllAsync();row.sinon={accepted:true,dispatchedAt:when}}catch(e){row.sinon={error:e.name}}admissions.push(row);
}
// Calibration only: intentionally incorrect independent models. These faults are designed here,
// not a held-out or statistically valid estimate of defect-detection effectiveness.
const faultCalibration={};for(const fault of ['reverse-ties','ignore-cancellation','omit-children']){const failed=plans.filter(p=>JSON.stringify(reference(p,fault))!==JSON.stringify(reference(p)));assert(failed.length);faultCalibration[fault]={programsDetecting:failed.length,firstSeed:failed[0].seed};}
const result={environment:{node:process.version,v8:process.versions.v8,platform:process.platform},pins:{clock:clockCommit,orderings:orderingsCommit,sinonVersion:sinonPkg.version,declaredSinonReleaseCommit:DECLARED_SINON_RELEASE_COMMIT},descriptorSha256:descriptorHash,scriptSha256:hash(fileURLToPath(import.meta.url)),seedBase,coverage,runs,endpoint,characterize,wall,admissions,faultCalibration,scope:'640 implementation/program executions; exact common bounded arithmetic only; no external-library defect claimed; model-fault calibration is not a held-out effectiveness study.'};
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'transfer-results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({coverage,implementationRuns:runs.length*5,characterize,wall,admissions,faultCalibration},null,2));
