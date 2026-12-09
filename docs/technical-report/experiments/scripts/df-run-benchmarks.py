"""Sequential fresh-process D2/F collection and transparent aggregation.

python3 experiments/scripts/df-run-benchmarks.py CHECKOUT REPORT_ROOT [--summarize-only]
Run only in the explicitly coordinated quiet experiment window. It does not
claim an otherwise dedicated host or statistically independent CPU samples.
"""
if not __debug__:
    raise SystemExit(
        "Validation requires assertions enabled; unset PYTHONOPTIMIZE and omit -O."
    )

from pathlib import Path
import argparse, json, subprocess, statistics, hashlib, datetime
p=argparse.ArgumentParser();p.add_argument('checkout');p.add_argument('output_root');p.add_argument('--summarize-only',action='store_true');a=p.parse_args()
repo=Path(a.checkout).resolve();root=Path(a.output_root).resolve();scripts=Path(__file__).resolve().parent;D=root/'evidence'/'D';F=root/'evidence'/'F'
for d in [D,F,D/'logs',F/'logs']:d.mkdir(parents=True,exist_ok=True)
manifest={'started_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'process_order':'D2 then F timings then fresh-process F retained heap; sequential, not concurrent','commands':[]}
def run(script,out,*args):
 cmd=['node','--expose-gc',str(scripts/script),str(repo),str(out),*map(str,args)]
 name=out.stem;log=out.parent/'logs'/f'{name}.log';log.parent.mkdir(parents=True,exist_ok=True)
 start=datetime.datetime.now(datetime.timezone.utc).isoformat()
 print('RUN',script,name,flush=True)
 with log.open('w') as f:r=subprocess.run(cmd,stdout=f,stderr=subprocess.STDOUT,cwd=root)
 manifest['commands'].append({'command':cmd,'started_utc':start,'ended_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'exit_code':r.returncode,'output':str(out.relative_to(root)),'log':str(log.relative_to(root))})
 (root/'evidence'/'df-command-ledger.json').write_text(json.dumps(manifest,indent=2)+'\n')
 if r.returncode:raise RuntimeError(f'Experiment failed, see {log}')
if not a.summarize_only:
 for i in range(3):run('d-backlog.mjs',D/f'backlog-process-{i}.json',i)
 for i in range(3):run('f-costs.mjs',F/f'costs-process-{i}.json',i)
 for i in range(3):
  for profile in ['default','deadline','exact']:
   for n in [5000,20000]:run('f-retained.mjs',F/f'retained-controller-{profile}-{n}-{i}.json',i,'controller',profile,n)
  for magnitude in ['subnormal','ordinary','epoch','huge']:
   for representation in ['number','bigint']:run('f-retained.mjs',F/f'retained-scalar-{representation}-{magnitude}-{i}.json',i,'scalar',f'{representation}-{magnitude}',20000)

def numeric_summary(values):
 return {'median':statistics.median(values),'min':min(values),'max':max(values),'samples':len(values)}
def summarize_rows(files,keys):
 groups={}
 for file in files:
  data=json.loads(file.read_text())
  for point in data['samples']:
   key=tuple(point[k] for k in keys);groups.setdefault(key,[]).append((data['processIndex'],point))
 result=[]
 for key,group in sorted(groups.items()):
  row=dict(zip(keys,key));row['process_medians_ms']=[{'processIndex':i,'ms':statistics.median(x['ms'] for x in point['measured'])} for i,point in sorted(group)]
  row['process_median_summary_ms']=numeric_summary([x['ms'] for x in row['process_medians_ms']]);row['all_measurements_ms']=numeric_summary([x['ms'] for _,point in group for x in point['measured']])
  if 'params' in group[0][1]:row['params']=group[0][1]['params'];row['group']=group[0][1]['group']
  if group[0][1]['measured'][0].get('firstCallbackMs') is not None:
   row['first_callback_process_medians_ms']=[{'processIndex':i,'ms':statistics.median(x['firstCallbackMs'] for x in point['measured'])} for i,point in sorted(group)]
   row['first_callback_process_summary_ms']=numeric_summary([x['ms'] for x in row['first_callback_process_medians_ms']])
  if 'delta' in group[0][1]['measured'][0]:
   row['operation_counts']=group[0][1]['measured'][0]['delta']
   assert all(x['delta']==row['operation_counts'] for _,point in group for x in point['measured'])
  result.append(row)
 return result
d=summarize_rows(sorted(D.glob('backlog-process-*.json')),['profile','n','k','operation']);f=summarize_rows(sorted(F.glob('costs-process-*.json')),['id'])
memory={}
for file in sorted(F.glob('retained-*.json')):
 if file.name=='retained-smoke.json':continue
 x=json.loads(file.read_text());memory.setdefault((x['kind'],x['condition'],x['count']),[]).append(x)
mem=[{'kind':kind,'condition':condition,'count':count,'retained_bytes':numeric_summary([x['retainedBytes'] for x in group]),'bytes_per_element':numeric_summary([x['bytesPerElement'] for x in group]),'process_samples':[{'processIndex':x['processIndex'],'retainedBytes':x['retainedBytes']} for x in group]} for (kind,condition,count),group in sorted(memory.items())]
(D/'backlog-summary.json').write_text(json.dumps({'aggregation':'Median of three fresh-process medians; each process has five measured repetitions. Raw min/max also shown, no confidence interval.','rows':d},indent=2)+'\n')
(F/'costs-summary.json').write_text(json.dumps({'aggregation':'Median of three fresh-process medians; each process has five measured repetitions. Raw min/max also shown, no confidence interval.','rows':f,'retained':mem},indent=2)+'\n')
hash_files=[scripts/'d-host-plans.mjs',scripts/'d-backlog.mjs',scripts/'f-costs.mjs',scripts/'f-retained.mjs',scripts/'df-run-benchmarks.py',scripts/'df-analyze.py']
if (root/'research'/'d-f-design.md').exists():hash_files.append(root/'research'/'d-f-design.md')
hashes={path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in hash_files}
(root/'evidence'/'df-script-hashes.json').write_text(json.dumps(hashes,indent=2)+'\n')
print(json.dumps({'D2_points':len(d),'F_timing_points':len(f),'F_retention_conditions':len(mem)}),flush=True)
