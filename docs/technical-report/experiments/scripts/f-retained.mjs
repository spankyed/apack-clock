/** F retained heap: one fresh process per sample and condition.
 * node --expose-gc experiments/scripts/f-retained.mjs CHECKOUT OUT INDEX KIND CONDITION COUNT
 * KIND = controller | scalar ; CONDITION = default|deadline|exact | number-MAGNITUDE|bigint-MAGNITUDE
 */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const [repoArg,outArg,indexArg,kind,condition,countArg]=process.argv.slice(2);
if(!countArg||!global.gc)throw Error('node --expose-gc ... CHECKOUT OUT INDEX KIND CONDITION COUNT required');
const repo=resolve(repoArg),out=resolve(outArg),count=Number(countArg),processIndex=Number(indexArg);
assert.equal(execFileSync('git',['-C',repo,'diff','HEAD','--','src'],{encoding:'utf8'}).trim(),'',`Modified src/ files in ${repo}; use a clean checkout.`);
const {floatToExact:E}=await import(pathToFileURL(resolve(repo,'src/exact-clock/exact.ts')));
const magnitudes={subnormal:[Number.MIN_VALUE,Number.MIN_VALUE],ordinary:[.125,1/1024],epoch:[1700000000000,1/256],huge:[2**900,2**848]};
let controller,values,detail,run;
if(kind==='controller'){
  const {ClockController}=await import(pathToFileURL(resolve(repo,'src',condition==='default'?'':`${condition}-clock`,'clock.ts')));
  const make=()=>new ClockController({monotonic:()=>0,wall:()=>0,timer:()=>()=>{},turn:()=>{throw Error('all entries future');}}),noop=()=>{};
  const warm=make();for(let i=0;i<64;i++)warm.clock.after(1+i/8,noop);warm.close();
  controller=make();run=()=>{for(let i=0;i<count;i++)controller.clock.after(1000+(i%997)/8,noop);assert.equal(controller.waiting(),count);};
  detail='Pending controller entries; one shared callback, cancel handles discarded, common Number source, imports/64-entry warmup/controller object outside baseline. Includes queue and per-entry scheduling representation; not user callback closure cost.';
}else{
  const [representation,m]=condition.split('-'),[base,step]=magnitudes[m];for(let i=0;i<64;i++)E(base+i*step);
  run=()=>{values=Array.from({length:count},(_,i)=>representation==='number'?base+i*step:E(base+i*step));assert.equal(values.length,count);};
  detail='Retained array of distinct source values; array representation and element retention both included, ordinary Number versus exact embedding. Not an allocation-rate or universal object-size claim.';
}
global.gc();const before=process.memoryUsage().heapUsed;run();global.gc();const after=process.memoryUsage().heapUsed;
const result={experiment:'F-retained',processIndex,kind,condition,count,retainedBytes:after-before,bytesPerElement:(after-before)/count,beforeHeapUsed:before,afterHeapUsed:after,detail,
  revision:execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),environment:{node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch,utc:new Date().toISOString()},scriptSha256:createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex')};
controller?.close();values=undefined;global.gc();mkdirSync(dirname(out),{recursive:true});writeFileSync(out,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({kind,condition,count,retainedBytes:result.retainedBytes}));
