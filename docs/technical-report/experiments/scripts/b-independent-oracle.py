"""Independent exact-rational validation of experiments A/B.

python3 experiments/scripts/b-independent-oracle.py V3_ROOT [V2_ROOT]

No production arithmetic helper is imported. Float observations are rounded by
Python's correctly rounded Fraction->float conversion; predecessor certificates
use math.nextafter. State transitions are declarative contract equations.
All JSON numeric literals are read as binary64, including integer-looking JS
decimal renderings such as 1152921504606847000 for 2**60.
"""
if not __debug__:
    raise SystemExit(
        "Validation requires assertions enabled; unset PYTHONOPTIMIZE and omit -O."
    )

from fractions import Fraction as Q
from pathlib import Path
from collections import Counter
import hashlib, json, math, struct, sys, platform

root=Path(sys.argv[1])
old=Path(sys.argv[2]) if len(sys.argv)>2 else None
def read(p): return json.loads(p.read_text(), parse_int=float)
def f(x): return Q.from_float(float(x))
U=Q(1,2**1074)
MAX=float.fromhex('0x1.fffffffffffffp+1023')
MAXQ=f(MAX)
def rn(x):
    try: return float(x)
    except OverflowError: return math.copysign(math.inf, x.numerator)
def down(x):
    y=rn(x)
    if y==math.inf: return MAX if x < Q(2**1024) else math.inf
    if y==-math.inf: return y
    return math.nextafter(y,-math.inf) if f(y)>x else y
def bits(x): return struct.unpack('>Q',struct.pack('>d',float(x)))[0]
def number(b): return struct.unpack('>d',struct.pack('>Q',b))[0]
def first_number(lo,p):
    if p(lo): return lo
    assert p(MAX), 'No finite crossing in selected corpus'
    a,b=bits(lo),bits(MAX)
    while a+1<b:
        m=(a+b)//2
        if p(number(m)): b=m
        else: a=m
    value=number(b)
    assert p(value) and not p(math.nextafter(value,-math.inf))
    return value

class State:
    def __init__(self, profile):
        self.profile=profile; self.exact=profile=='exact'; self.T=Q(0);self.B=Q(0);self.R=Q(0);self.paused=None
        self.W=-MAXQ;self.WO=Q(0);self.said=-math.inf;self.checked=0;self.positive=0;self.zero=0
    def raw(self): return rn(self.T) if self.exact else down(self.T)
    def active_at(self,r):
        return self.B+r-self.R if self.exact else f(min(rn(self.B+f(rn(r-self.R))),float(r)))
    def active(self):
        effective=self.paused if self.paused is not None else self.T if self.exact else f(self.raw())
        return self.active_at(effective)
    def check(self,s):
        assert float(s['raw'])==self.raw(), ('raw',self.profile,s,self.T)
        assert float(s['active'])==rn(self.active()), ('active',self.profile,s,self.B,self.R,self.T)
        self.said=max(self.said,down(self.W+self.T-self.WO))
        assert float(s['wall'])==self.said, ('wall',self.profile,s,self.W,self.T,self.WO)
        if self.exact:
            assert Q(int(s['exactUnits']))*U==self.T, ('exact coordinate',s,self.T)
        assert self.T>=0 and self.T<=MAXQ
        self.checked+=1
    def due(self,d):
        return self.active()+f(d) if self.exact else f(rn(self.active()+f(d)))
    def crossing(self,due):
        if self.exact: return max(self.T,self.R+due-self.B)
        raw=first_number(self.raw(),lambda r:self.active_at(f(r))>=due)
        return max(self.T,f(raw))
    def op(self,item):
        self.check(item['before'])
        op=item['op']
        if op=='advance':
            exact=self.T+f(item['ms'])
            if self.exact or self.paused is not None: self.T=exact
            else: self.T=max(exact,self.crossing(self.due(item['ms'])))
        elif op=='suspend':
            if self.paused is None:self.paused=self.T if self.exact else f(self.raw())
        elif op=='resume':
            if self.paused is not None:
                at=self.T if self.exact else f(self.raw())
                self.positive+=int(at>self.paused);self.zero+=int(at==self.paused)
                if self.exact or at!=self.paused:self.B=self.active_at(self.paused);self.R=at
                self.paused=None
        elif op=='setWall': self.W=f(item['ms']);self.WO=self.T
        else: raise AssertionError(op)
        self.check(item['after'])

samples=read(root/'evidence/A/independent-embeddings.json')
for s in samples:
    expected=f(float(s['number']))/U
    assert expected.denominator==1 and expected.numerator==int(s['units'])
negative_gaps={'equalNumberSamplesGap':str(f(.16000000000000003)-(f(.01)+f(.2)-f(.05))),
               'relativeWallTargetGap':str(f(1.1)-(f(1)+f(.1)))}
assert negative_gaps['equalNumberSamplesGap']==str(Q(13,2**59))
assert negative_gaps['relativeWallTargetGap']==str(Q(3,2**55))
counter=Counter();certificates=[];state_checks=0
for index,c in enumerate(read(root/'evidence/B/boundaries.json')):
    s=State(c['profile'])
    for op in c['operations']: s.op(op)
    s.check(c['before']);lower=s.T;lower_raw=s.raw();due=s.due(c['duration'])
    if not s.exact: assert due==f(c['due'])
    crossing=s.crossing(due);s.T=crossing
    s.check(c['at']);s.check(c['after'])
    assert s.active()>=due
    category='strict_future' if crossing>lower else 'eligible_at_lower_bound'
    if crossing>lower:
        if s.exact:
            assert s.active_at(crossing-U)<due
        else:
            assert s.raw()>lower_raw and s.active_at(f(math.nextafter(s.raw(),-math.inf)))<due
    counter[f'{c["profile"]}/{category}']+=1
    counter[f'{c["profile"]}/positive_pauses']+=s.positive
    counter[f'{c["profile"]}/zero_pauses']+=s.zero
    certificates.append({'case':index,'profile':c['profile'],'category':category,
                         'first_coordinate_units':str(int(crossing/U)),'due_units':str(int(due/U)),
                         'positive_pauses':s.positive,'zero_pauses':s.zero})
    s.op(c['continuation']);state_checks+=s.checked

mixedcert=[]
for index,c in enumerate(read(root/'evidence/B/mixed.json')):
    s=State(c['profile'])
    for op in c['operations']:s.op(op)
    s.check(c['before'])
    pending={x['id']:{**x,'due':s.due(x['value']) if x['kind']=='duration' else f(x['value'])} for x in c['specs']}
    for event in c['events']:
        assert set(event['pendingBefore'])==set(pending)
        lower=s.T
        candidates={key:s.crossing(x['due']) if x['kind']=='duration' else max(s.T,s.WO+x['due']-s.W) for key,x in pending.items()}
        first=min(candidates.values());assert candidates[event['id']]==first, ('skipped earlier competitor',c,event,candidates)
        s.T=first;s.check(event['at']);item=pending[event['id']]
        if item['kind']=='duration':assert s.active()>=item['due']
        else:assert s.said>=float(item['due'])
        if first>lower:
            if item['kind']=='wall':assert s.W+(first-U)-s.WO<item['due']
            elif s.exact:assert s.active_at(first-U)<item['due']
            else:assert s.active_at(f(math.nextafter(s.raw(),-math.inf)))<item['due']
        del pending[event['id']]
        mixedcert.append({'case':index,'profile':c['profile'],'selected':event['id'],'eligible_at_lower_bound':first==lower,'first_coordinate_units':str(int(first/U)),'remaining_competitors':len(pending)})
    assert not pending;s.check(c['end']);state_checks+=s.checked

oldpath=old/'evidence/numerical/numerical-results.json' if old else root/'evidence/B/v2-boundary-source.json'
baseline=read(oldpath)['number_boundary_certificates'];oldcounts=Counter()
for c in baseline:
    base,anchor=f(c['base']),f(c['anchor'])
    active=lambda r:min(rn(base+f(rn(f(r)-anchor))),r)
    assert active(c['end_raw'])>=c['due']
    strict=c['end_raw']>c['start_raw']
    if strict:assert active(math.nextafter(c['end_raw'],-math.inf))<c['due']
    else:assert c['end_raw']==c['start_raw'] and active(c['start_raw'])>=c['due']
    oldcounts[f'{c["profile"]}/'+('strict_future' if strict else 'eligible_at_lower_bound')]+=1
assert sum(oldcounts.values())==392
assert sum(v for k,v in oldcounts.items() if k.endswith('/strict_future'))==208
assert sum(v for k,v in oldcounts.items() if k.endswith('/eligible_at_lower_bound'))==184

grouping=read(root/'evidence/B/grouping.json')
interrupts=read(root/'evidence/B/interrupted.json')
counts={'newBoundaryCategories':dict(counter),'mixedFirstSelectionCertificates':len(mixedcert),
        'mixedStrictFuture':sum(not x['eligible_at_lower_bound'] for x in mixedcert),
        'mixedLowerBound':sum(x['eligible_at_lower_bound'] for x in mixedcert),
        'stateProjectionChecks':state_checks,'verifiedV2Categories':dict(oldcounts),
        'verifiedIndependentEmbeddings':len(samples),'negativeControlExactGaps':negative_gaps,
        'groupingFamilies':len(grouping),'groupingExecutions':sum(len(c['records']) for c in grouping),
        'legitimateExtendedEndpoints':sum(int(c['extendedEndpoints']) for c in grouping),
        'interruptions':dict(Counter(c['kind'] for c in interrupts)),
        'mismatches':0}
result={'experiment':'A independent embeddings and B stateful rational/predecessor certificates',
        'python':platform.python_version(),'scriptSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'baselineArtifactSha256':hashlib.sha256(oldpath.read_bytes()).hexdigest(),
        'counts':counts,
        'limitations':'Binary search in the Python oracle independently evaluates rational forward predicates, supplemented by explicit predecessor/analytic wall/exact certificates. Exact private source coordinate is measured directly. Number hidden coordinate is validated through both projected sources and continuation, not directly exposed; predecessor certificates establish the least eligible raw Number, not public observation injectivity.'}
(root/'evidence/B/oracle-summary.json').write_text(json.dumps(result,indent=2)+'\n')
(root/'evidence/B/boundary-certificates.json').write_text(json.dumps(certificates,indent=2)+'\n')
(root/'evidence/B/mixed-certificates.json').write_text(json.dumps(mixedcert,indent=2)+'\n')
(root/'evidence/A/independent-oracle.json').write_text(json.dumps({'embeddingChecks':len(samples),'mismatches':0,'negativeControlGaps':negative_gaps,'python':platform.python_version(),'scriptSha256':result['scriptSha256']},indent=2)+'\n')
print(json.dumps(result,indent=2))
