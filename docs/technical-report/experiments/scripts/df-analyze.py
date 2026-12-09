"""Produce focused, mechanically selected tables after D/F aggregation. No new experiments."""
from pathlib import Path
import argparse,json
p=argparse.ArgumentParser();p.add_argument('report_root');p.add_argument('--out',type=Path,default=None,help='Output Markdown path (default: <report_root>/research/d-f-results.md)');a=p.parse_args();root=Path(a.report_root)
d=json.loads((root/'evidence/D/backlog-summary.json').read_text())['rows'];fdata=json.loads((root/'evidence/F/costs-summary.json').read_text());f={r['id']:r for r in fdata['rows']}
def med(r):return r['process_median_summary_ms']['median']
def cell(r):
 s=r['process_median_summary_ms'];return f"{s['median']:.3f} [{s['min']:.3f}, {s['max']:.3f}]"
lookup={(r['profile'],r['n'],r['k'],r['operation']):r for r in d}
lines=['# D2/F measured results','', 'All timing cells below are **median of three fresh-process medians [minimum, maximum process median]**, in milliseconds unless stated otherwise. Each process contributes five measured repetitions after two warmups. Raw min/max across all fifteen samples are retained in the JSON summaries. No confidence interval or cross-engine generalization is asserted.','', '## D2: full promotion backlogs','', '`n` includes one controlling active-time wait; `k=n-1` unresolved wall deadlines have just become eligible.','', '| Profile | n | now() | resume() | cancel controlling wait | wake to first callback | total wake |','|---|---:|---:|---:|---:|---:|---:|']
for n in [128,4096,32768]:
 for profile in ['deadline','exact']:
  rows=[lookup[(profile,n,n-1,op)] for op in ['now','resume','cancellation','timer-wake']]
  c=rows[-1]['first_callback_process_summary_ms'];first=f"{c['median']:.3f} [{c['min']:.3f}, {c['max']:.3f}]"
  lines.append(f"| {profile} | {n:,} | {cell(rows[0])} | {cell(rows[1])} | {cell(rows[2])} | {first} | {cell(rows[3])} |")
lines+=['','Setup/admission, assertions, cleanup and pre-measurement GC are excluded. `now`, `resume` and cancellation dispatch no user callback in the timed interval. The wake invokes one minimal callback; the first-callback value is captured at its entry. These are controlled synchronous costs, not real timer delivery latency.','', '## D2: fixed promotion work, changing queue size','', '| Profile | n | k | now() | resume() |','|---|---:|---:|---:|---:|']
for n in [128,4096,32768]:
 for profile in ['deadline','exact']:
  lines.append(f"| {profile} | {n:,} | 16 | {cell(lookup[(profile,n,16,'now')])} | {cell(lookup[(profile,n,16,'resume')])} |")
for threshold in [1,16.7]:
 hit=[r for r in d if med(r)>=threshold]
 lines+=['',f"Predeclared illustrative budget **{threshold:g} ms**: {len(hit)} of {len(d)} operation/queue/promotion points have a median of process medians at or above the threshold. This count characterizes this selected matrix, not a workload prevalence estimate."]
lines+=['','## F: source embedding and projected public observations','', 'Total milliseconds for 50,000 `monotonic()` calls. Exact adapters supply precomputed E(the same Number inputs); upstream embedding is outside this interval.','', '| Magnitude / pattern | default Number source | deadline Number source | exact Number source | exact equivalent-information adapter |','|---|---:|---:|---:|---:|']
for mag,pattern in [('ordinary','repeated'),('ordinary','changing'),('epoch','changing'),('huge','changing')]:
 ids=[f'source/{p}/{s}/{mag}/{pattern}' for p,s in [('default','number'),('deadline','number'),('exact','number'),('exact','exact-same-information')]]
 lines.append(f"| {mag} / {pattern} | "+' | '.join(cell(f[i]) for i in ids)+' |')
lines+=['','## F: selected component loops','', 'Milliseconds for 100,000 operations. Includes array indexing and result consumption; operations/controls are not generally semantic substitutes and cannot be directly subtracted.','', '| Component | median [process-median range] |','|---|---:|']
for label,id in [('Embed ordinary changing Number','embed/ordinary/changing'),('Nearest projection, ordinary inexact coordinate','project-nearest/ordinary/changing'),('Downward projection, ordinary inexact coordinate','project-floor/ordinary/changing'),('Exact add, ordinary operands','bigint-add/ordinary/ordinary'),('Exact subtract, ordinary operands','bigint-subtract/ordinary/ordinary'),('Exact compare, ordinary operands','bigint-compare/ordinary/ordinary'),('Exact add, huge/subnormal operands','bigint-add/huge/subnormal'),('Nearest projection, subnormal','project-nearest/subnormal/changing'),('Nearest projection, huge inexact coordinate','project-nearest/huge/changing')]:lines.append(f'| {label} | {cell(f[id])} |')
lines+=['','## F: integrated controller and driver examples','', '| Workload | default | deadline | exact |','|---|---:|---:|---:|']
for label,ids in [
 ('Register 4,096; cancel alternate',[f'queue/register-cancel/{p}/4096' for p in ['default','deadline','exact']]),
 ('Dispatch 4,096 pre-registered due callbacks',[f'queue/dispatch/{p}/4096' for p in ['default','deadline','exact']]),
 ('1,024 distinct fractional driver events',[f'driver/drain/{p}/1024' for p in ['default','deadline','exact']]),
 ('1,000 request timeouts, 80% cancelled, remaining timeouts + retry backoffs',[f'mixed-timeouts/{p}/1000' for p in ['default','deadline','exact']])]:lines.append(f'| {label} | '+' | '.join(cell(f[i]) for i in ids)+' |')
lines+=['','Driver measurements include native Promise/turn barriers and scheduling. The request-shaped controller workload is a controlled timing pattern and does not time networking or the complete Experiment C consumer.','', '## F: retained heap','', 'One fresh process per sample; three samples per condition. Controller rows retain 20,000 entries sharing one callback and discard cancel handles. Scalar rows retain 20,000 distinct values.','', '| Kind | Condition | median bytes/element [process range] | total median MiB |','|---|---|---:|---:|']
for r in fdata['retained']:
 if r['count']!=20000:continue
 b=r['bytes_per_element'];total=r['retained_bytes']['median']/2**20
 lines.append(f"| {r['kind']} | {r['condition']} | {b['median']:.1f} [{b['min']:.1f}, {b['max']:.1f}] | {total:.3f} |")
lines+=['','Array layout, queue capacity, entry shape, and exact integer representation are included in these retained-heap deltas. They are not allocation rates or portable per-object sizes.','', 'Full raw evidence: `evidence/D/backlog-process-*.json`, `evidence/D/backlog-summary.json`, `evidence/F/costs-process-*.json`, `evidence/F/retained-*.json`, `evidence/F/costs-summary.json`. The command ledger and script hashes are under `evidence/df-*`.','']
out_path=(a.out if a.out is not None else root/'research/d-f-results.md').resolve();out_path.parent.mkdir(parents=True,exist_ok=True);out_path.write_text('\n'.join(lines));print(out_path)
