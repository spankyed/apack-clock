/** Experiment D1. Node >=24; unmodified source imports; no elapsed-time benchmarks.
 * node experiments/scripts/d-host-plans.mjs CHECKOUT OUTPUT_JSON
 * Host law: timers run at their own requested deadline + {0,.25} ms, except explicitly labelled
 * early/stale notifications. Turns are deferred FIFO at the current source coordinate. Source
 * interventions occur between servicing steps. All user callbacks are synchronous in this experiment.
 */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const [repoArg,outArg]=process.argv.slice(2);if(!outArg)throw Error('CHECKOUT OUTPUT_JSON required');
const repo=resolve(repoArg),out=resolve(outArg),modules={};
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'',`Modified src/ files in ${repo}; use a clean checkout.`);
for(const profile of ['default','deadline','exact']) modules[profile]=await import(pathToFileURL(resolve(repo,'src',profile==='default'?'':`${profile}-clock`,'clock.ts')));
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
// Independent standard binary64 decomposition, used only for eligibility assertions.
function embed(x){const b=Buffer.allocUnsafe(8);b.writeDoubleBE(x);const z=b.readBigUInt64BE(),s=z>>63n,e=(z>>52n)&2047n,f=z&((1n<<52n)-1n);assert.notEqual(e,2047n);const a=e===0n?f:((1n<<52n)|f)<< (e-1n);return s?-a:a;}
function approximateUnits(x){if(x===0n)return 0;const negative=x<0n,a=negative?-x:x,n=a.toString(2).length,shift=Math.max(0,n-53);return (negative?-1:1)*Number(a>>BigInt(shift))*2**(shift-1074);}

function world(profile,late=0,Controller=modules[profile].ClockController){
  let raw=0,wall=1000,said=-Infinity,base=profile==='exact'?0n:0,anchor=profile==='exact'?0n:0,pause;
  let phase='construct',duringAdmission=false,replacePossible=false,timerHook,turnHead=0,closed=false;
  const timers=[],turns=[],callbacks=[],operations=[],counts={arms:0,replacements:0,cancellations:0,timerDeliveries:0,earlyDeliveries:0,staleDeliveries:0,turnRegistrations:0,turnDeliveries:0,monotonicReads:0,wallReads:0,peakLiveTimers:0,peakQueuedTurns:0};
  const active=()=>profile==='exact'?base+(embed(pause??raw)-anchor):Math.min(base+((pause??raw)-anchor),pause??raw);
  const live=()=>timers.filter(t=>t.live);
  const c=new Controller({monotonic:()=>{counts.monotonicReads++;return raw;},wall:()=>{counts.wallReads++;if(Number.isFinite(wall))said=Math.max(said,wall);return wall;},
    timer:(ms,run)=>{assert.ok(ms>0&&Number.isFinite(ms)&&ms<=0x7fffffff);const t={id:timers.length,askedAt:raw,ms,at:raw+ms,run,live:true,phase};timers.push(t);counts.arms++;if(replacePossible)counts.replacements++;replacePossible=false;counts.peakLiveTimers=Math.max(counts.peakLiveTimers,live().length);assert.ok(live().length<=1,'more than one live host timer');timerHook?.();return()=>{if(t.live){counts.cancellations++;t.live=false;replacePossible=true;}};},
    turn:run=>{turns.push(run);counts.turnRegistrations++;counts.peakQueuedTurns=Math.max(counts.peakQueuedTurns,turns.length-turnHead);}
  });
  function op(label,fn){phase=label;replacePossible=false;const value=fn();assert.ok(live().length<=1);operations.push({label,raw,wall,waiting:c.waiting(),liveTimers:live().length,queuedTurns:turns.length-turnHead});return value;}
  function move(to){assert.ok(to>=raw&&Number.isFinite(to));wall+=to-raw;raw=to;}
  function runTurn(){if(turnHead===turns.length)return false;phase='turn-delivery';replacePossible=false;counts.turnDeliveries++;turns[turnHead++]();return true;}
  function deliver(t,kind='timer'){phase=`${kind}-delivery`;replacePossible=false;if(kind==='stale'){counts.staleDeliveries++;const ran=callbacks.length,before={...counts};t.run();assert.equal(callbacks.length,ran,'stale callback dispatched user work');assert.deepEqual(counts,before,'stale notification changed source reads or owned scheduling resources');return;}
    assert.ok(t.live);t.live=false;counts.timerDeliveries++;if(kind==='early')counts.earlyDeliveries++;t.run();}
  function service(horizon=Infinity){let steps=0;while(steps++<20000){if(runTurn())continue;const t=live()[0];if(!t||t.at+late>horizon)break;move(Math.max(raw,t.at+late));deliver(t);}assert.ok(steps<20000,'finite scenario did not terminate');if(Number.isFinite(horizon)&&horizon>raw)move(horizon);}
  function schedule(kind,value,label,effect){const due=kind==='after'?(profile==='exact'?active()+embed(Math.max(0,value)):active()+Math.max(0,value)):value;let ran=false,cancelled=false;duringAdmission=true;
    const off=c.clock[kind](value,()=>{assert.equal(duringAdmission,false,'inline dispatch');assert.equal(cancelled,false,'cancelled work ran');assert.equal(ran,false,'duplicate dispatch');assert.equal(pause,undefined,'dispatch while suspended');ran=true;const a=active();if(kind==='after')assert.ok(a>=due,`${profile} duration dispatched early`);else assert.ok(said>=due,`${profile} wall target dispatched before observed eligibility`);callbacks.push({label,kind,raw,wall,active:profile==='exact'?approximateUnits(a):a,activeLatenessMs:kind==='after'?(profile==='exact'?approximateUnits(a-due):a-due):null,observedWallExcessMs:kind==='until'?said-due:null});effect?.();});duringAdmission=false;
    return()=>{cancelled=true;off();};}
  function suspend(){op('suspend',()=>{pause=raw;c.suspend();});}
  function resume(){op('resume',()=>{if(pause!==undefined){if(profile==='exact'){base=active();anchor=embed(raw);}else if(raw!==pause){base=active();anchor=raw;}pause=undefined;}c.resume();});}
  function close(){op('close',()=>{c.close();closed=true;});while(runTurn()){}for(const t of timers.filter(t=>!t.live).slice(0,4))deliver(t,'stale');assert.equal(c.waiting(),0);assert.equal(live().length,0);assert.equal(turns.length-turnHead,0);}
  return {c,counts,callbacks,operations,timers,op,schedule,move,service,suspend,resume,close,
    setWall(x){wall=x;},setTimerHook(f){timerHook=f;},get raw(){return raw;},get wall(){return wall;},live,
    early(){const t=live()[0];assert.ok(t);deliver(t,'early');},stale(t){deliver(t,'stale');},
    result(){assert.ok(closed);return {profile,late,counts,callbacks,operations,timerPlan:timers.map(({run,...t})=>t),final:{waiting:c.waiting(),liveTimers:live().length,queuedTurns:turns.length-turnHead}};}
  };
}
const results=[];
function run(name,profile,late,fn){const w=world(profile,late);fn(w);w.close();results.push({name,...w.result()});}
for(const late of [0,.25])for(const profile of ['default','deadline','exact']){
  run('fractions-partial-progress-early-reentrant',profile,late,w=>{
    w.op('initial',()=>w.schedule('after',1.1,'initial',()=>{w.schedule('after',0,'nested-now');w.schedule('after',.125,'nested-future');}));w.move(.3);
    w.op('earlier',()=>w.schedule('after',.4,'earlier'));const off=w.op('later',()=>w.schedule('after',20,'cancelled-later'));w.op('cancel-later',off);
    const stale=w.timers[0];w.move(.5);w.op('early-notification',()=>w.early());w.stale(stale);w.service(5);
    assert.deepEqual(w.callbacks.map(x=>x.label),['earlier','initial','nested-now','nested-future']);
  });
  run('suspend-resume-zero-span-and-cleanup',profile,late,w=>{
    w.op('duration',()=>w.schedule('after',.5,'duration'));w.move(.25);w.suspend();w.move(100.25);
    w.op('paused-immediate',()=>w.schedule('after',0,'paused-immediate'));if(profile!=='default')w.op('paused-wall',()=>w.schedule('until',w.wall-1,'paused-wall'));
    w.move(100.5);w.resume();w.suspend();w.resume();w.service(102);
    assert.ok(w.callbacks.some(x=>x.label==='duration'));w.op('pending-at-close',()=>w.schedule('after',100,'closed-work'));
  });
  run('immediate-burst-cancellation',profile,late,w=>{
    w.op('burst',()=>{for(let i=0;i<512;i++){const off=w.schedule('after',0,`burst-${i}`);if(i%3===0)off();}});w.service(0);assert.equal(w.callbacks.length,341);
  });
  run('noncontrolling-duration-insertions',profile,late,w=>{
    w.op('first',()=>w.schedule('after',1,'first'));w.op('bulk',()=>{for(let i=0;i<1000;i++){const off=w.schedule('after',50+i,`later-${i}`);off();}});assert.equal(w.counts.arms,1);w.service(2);
  });
  run('new-earlier-duration-covered-by-existing-plan',profile,late,w=>{
    w.op('initial',()=>w.schedule('after',1.5,'original'));w.move(1.25);w.op('earlier-but-covered',()=>w.schedule('after',.125,'earlier'));w.service(3);
    assert.deepEqual(w.callbacks.map(x=>x.label),['earlier','original']);assert.equal(w.counts.arms,profile==='default'?2:1);
  });
  run('registration-time-pause-resume',profile,late,w=>{
    let once=true;w.setTimerHook(()=>{if(once){once=false;w.suspend();w.resume();}});w.op('reentrant-arm',()=>w.schedule('after',2,'reentrant'));w.service(3);assert.equal(w.callbacks.length,1);
  });
  if(profile!=='default'){
    run('cross-queue-earlier-later-wall-jumps',profile,late,w=>{
      w.op('duration',()=>w.schedule('after',5,'duration'));w.op('later-wall',()=>w.schedule('until',1008.5,'later-wall'));w.move(.125);
      w.op('earlier-wall',()=>w.schedule('until',1001.5,'earlier-wall'));w.setWall(1100);w.op('observe-forward',()=>w.c.clock.now());w.service(.125);
      w.setWall(800);w.op('observe-backward',()=>w.c.clock.now());w.op('future-wall-after-rollback',()=>w.schedule('until',1110,'wall-after-rollback'));w.service(312);
      assert.deepEqual(w.callbacks.map(x=>x.label),['earlier-wall','later-wall','duration','wall-after-rollback']);
    });
    run('fractional-noncontrolling-cross-queue-1000',profile,late,w=>{
      w.setWall(0);w.op('controlling-duration',()=>w.schedule('after',10000.1,'duration'));
      for(let i=1;i<=1000;i++){w.move(i+(.9-.0005*i));w.op('noncontrolling-wall',()=>w.schedule('until',10000.8-.0005*i,`wall-${i}`));}
      assert.equal(w.counts.arms,1);assert.equal(w.counts.cancellations,0);w.service(10003);assert.equal(w.callbacks.length,1001);
    });
  }
}
// Controlled ablation of the original-horizon clause, not a changed library revision and not a
// held-out fault-detection study. This isolates the existing regression witness's operation count.
const ablations=[];
for(const profile of ['deadline','exact']){
  const source=resolve(repo,'src',`${profile}-clock`,'clock.ts'),original=readFileSync(source,'utf8');
  const clause=profile==='deadline'?' || left >= armed.left - (raw - armed.armedAt)':' ||\n        left >= armed.left - (raw - armed.armedAt)';
  if(!original.includes(clause))throw Error(`ablation clause missing: ${profile}`);
  const dir=resolve(dirname(out),'ablation',profile);mkdirSync(dir,{recursive:true});
  writeFileSync(resolve(dir,'clock.ts'),original.replace(clause,''));if(profile==='exact')writeFileSync(resolve(dir,'exact.ts'),readFileSync(resolve(repo,'src/exact-clock/exact.ts')));
  const {ClockController}=await import(pathToFileURL(resolve(dir,'clock.ts')));const w=world(profile,0,ClockController);w.setWall(0);
  w.schedule('after',10000.1,'duration');for(let i=1;i<=1000;i++){w.move(i+(.9-.0005*i));w.op('noncontrolling-wall',()=>w.schedule('until',10000.8-.0005*i,`wall-${i}`));}
  const registrationsBeforeService=w.counts.arms,cancellationsBeforeService=w.counts.cancellations;w.close();ablations.push({profile,registrationsBeforeService,cancellationsBeforeService,sourceSha256:sha(source),ablatedSha256:sha(resolve(dir,'clock.ts')),deletedClause:clause});
}
const evidence={experiment:'D1',revision:execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,utc:new Date().toISOString()},scriptSha256:sha(fileURLToPath(import.meta.url)),
  deliveryLaw:'Per-controller requested timers at requested raw deadline + lateness (0 or .25 ms); deferred FIFO turns at unchanged raw time. Explicit early and stale injections labelled. No native event-loop latency measurement.',
  definitions:{replacement:'New timer registration following a live cancellation during the same public-operation/delivery phase; explicit close has no following registration.',durationLatency:'Active coordinate at dispatch minus stored contract deadline; exact comparisons use an independent IEEE-754 bit decomposition.',wallExcess:'Greatest observed finite wall sample minus target, not reconstruction of historical crossing time.',reads:'All actual controller source calls; callback assertions do not call public clock observations.'},
  structuralCoverage:['fractional waits','partially elapsed plans','early and stale timer notifications','cross-queue earlier/later entries','1000 noncontrolling cross-queue insertions','1000 noncontrolling duration insertions','wall forward and backward jumps','callback registration','positive and zero-length pauses','registration-time pause/resume reentry','512 immediate registrations with 171 cancellations','close cleanup'],
  summary:{scenarios:results.length,callbacks:results.reduce((a,r)=>a+r.callbacks.length,0),maxLiveTimers:Math.max(...results.map(r=>r.counts.peakLiveTimers)),maxQueuedTurns:Math.max(...results.map(r=>r.counts.peakQueuedTurns)),allFinalResourcesZero:results.every(r=>Object.values(r.final).every(v=>v===0))},results,ablations};
mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({summary:evidence.summary,ablations},null,2));
