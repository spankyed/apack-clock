"""Original explanatory figures; data derive from the paper's constructed histories and exact arithmetic."""
if not __debug__:
    raise SystemExit(
        "Validation requires assertions enabled; unset PYTHONOPTIMIZE and omit -O."
    )

from pathlib import Path
from fractions import Fraction
import argparse
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np

REPORT_ROOT=Path(__file__).resolve().parents[2]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--backlog-summary',type=Path,required=True,help='Path to recorded evidence/D/backlog-summary.json (from the report-v3.5 archive or a D2 rerun).')
parser.add_argument('--out',type=Path,default=REPORT_ROOT/'assets',help='Output directory for rendered figures (default: docs/technical-report/assets).')
cli_args=parser.parse_args()
OUT=cli_args.out.resolve();OUT.mkdir(parents=True,exist_ok=True)
plt.rcParams.update({'font.family':'DejaVu Sans','font.size':9,'axes.spines.top':False,'axes.spines.right':False,'axes.titleweight':'bold','pdf.fonttype':42})
blue='#24567C';green='#237C68';gray='#64748B';orange='#B45309'

fig,axes=plt.subplots(1,2,figsize=(7.0,2.65),sharey=True)
for ax,jump,color,name in zip(axes,[25,75],[blue,green],['History A: early jump','History B: late jump']):
    ax.plot([0,jump,jump,100],[0,jump,jump+100,200],color=color,lw=2)
    ax.scatter([0,100],[0,200],s=28,color='#111827',zorder=5)
    ax.axhline(125,color=orange,ls='--',lw=1)
    ax.axvline(50,color=gray,ls=':',lw=1)
    ax.scatter([jump],[125],s=32,facecolors='white',edgecolors=color,zorder=6)
    ax.text(3,132,'wall deadline 125',color=orange,fontsize=8)
    ax.text(52,12,'duration\nthreshold 50',color=gray,fontsize=8)
    ax.annotate(f'crosses at {jump}',(jump,125),(jump-15,170 if jump==25 else 75),fontsize=8,color=color,arrowprops={'arrowstyle':'->','color':color,'lw':.8})
    ax.set(xlim=(-3,103),ylim=(-5,215),xlabel='Raw monotonic time',title=name)
    ax.set_xticks([0,25,50,75,100]);ax.grid(alpha=.12)
axes[0].set_ylabel('Unobserved wall trajectory')
fig.tight_layout(w_pad=2)
for ext in ['pdf','png']:fig.savefig(OUT/f'indistinguishable-histories.{ext}',dpi=200,bbox_inches='tight')
plt.close(fig)

a,b=Fraction.from_float(.1),Fraction.from_float(.2)
start=a+b;due=Fraction.from_float(.1+.2);delta=due-start
assert delta==Fraction(1,2**55) and float(start)==float(due)
fig,ax=plt.subplots(figsize=(7.0,2.5))
ax.axvspan(0,2,facecolor=blue,alpha=.08)
ax.hlines(.35,-.25,2.2,color=gray,lw=1)
ax.vlines([0,1],[.22,.22],[.48,.48],color=[green,orange],lw=2)
ax.scatter([0,1],[.35,.35],s=48,color=[green,orange],zorder=4)
ax.text(0,.53,'Split increments\nE(0.1) + E(0.2)\nwait pending',ha='center',va='bottom',color=green)
ax.text(1,.05,'One increment\nE(0.1 + 0.2)\nwait eligible',ha='center',va='top',color=orange)
ax.annotate('',xy=(1,1.1),xytext=(0,1.1),arrowprops={'arrowstyle':'<->','color':gray})
ax.text(.5,1.15,r'$\Delta = 2^{-55}$ ms',ha='center',color=gray)
ax.text(1.05,1.5,'Both public nearest-even observations:\n0.30000000000000004',ha='center',va='center',color=blue)
ax.set(xlim=(-.45,2.25),ylim=(-.62,1.78));ax.axis('off')
fig.tight_layout()
for ext in ['pdf','png']:fig.savefig(OUT/f'equal-observations.{ext}',dpi=200,bbox_inches='tight')
plt.close(fig)
print('Rendered two original figures as PDF and PNG.')

# Empirical figure: source data, process aggregation and ranges are archived.
import json
backlog=json.loads(cli_args.backlog_summary.resolve().read_text())['rows']
fig,ax=plt.subplots(figsize=(7.0,3.15))
for profile,color in [('deadline',blue),('exact',orange)]:
    for full,style,marker,label in [(True,'-','o','full backlog'),(False,'--','s','16 reached')]:
        rows=sorted([v for v in backlog if v['profile']==profile and v['operation']=='now' and v['k']==(v['n']-1 if full else 16)],key=lambda v:v['n'])
        assert len(rows)==3,(profile,full,len(rows))
        xs=np.array([v['n'] for v in rows]);ys=np.array([v['process_median_summary_ms']['median'] for v in rows])
        low=np.array([v['process_median_summary_ms']['min'] for v in rows]);high=np.array([v['process_median_summary_ms']['max'] for v in rows])
        ax.errorbar(xs,ys,yerr=[ys-low,high-ys],color=color,linestyle=style,marker=marker,lw=1.6,markersize=4,capsize=3,label=f'{profile}: {label}')
ax.set_xscale('log',base=2);ax.set_yscale('log')
ax.set_xticks([128,4096,32768],['128','4,096','32,768'])
ax.set_yticks([.01,.1,1,10,100],['0.01','0.1','1','10','100'])
ax.set_ylim(.01,100);ax.set_xlim(85,52000)
ax.set_xlabel('Pending entries n');ax.set_ylabel('Synchronous now() time (ms)')
for budget,label in [(1,'1 ms'),(16.7,'16.7 ms')]:
    ax.axhline(budget,color=gray,ls=':',lw=.9)
    ax.text(.02,budget*1.12,label,transform=ax.get_yaxis_transform(),color=gray,fontsize=8)
ax.grid(axis='y',which='major',alpha=.12)
ax.legend(loc='upper left',ncol=2,frameon=False,fontsize=7.7,handlelength=2,columnspacing=1.2)
fig.tight_layout()
for ext in ['pdf','png','svg']:fig.savefig(OUT/f'promotion-backlogs.{ext}',dpi=200,bbox_inches='tight')
plt.close(fig)
print('Rendered measured promotion-backlog figure with process-median ranges.')
