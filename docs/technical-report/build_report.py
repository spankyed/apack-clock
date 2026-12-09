"""Build accessible Markdown and publication LaTeX/PDF from one manuscript.
Requires Pandoc and either Tectonic or XeLaTeX. Figure regeneration additionally
requires NumPy and Matplotlib. No network is needed when TeX dependencies are
already installed or cached.
"""
from pathlib import Path
import argparse,html,os,re,subprocess,sys,textwrap
ROOT=Path(__file__).resolve().parent
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--pdf-engine',choices=['tectonic','xelatex'],default='tectonic')
parser.add_argument('--regenerate-figures',action='store_true',help='Regenerate figures into assets/ using experiments/scripts/make_figures.py.')
parser.add_argument('--backlog-summary',type=Path,help='Path to recorded evidence/D/backlog-summary.json (required with --regenerate-figures).')
parser.add_argument('--skip-figures',action='store_true',help='Use committed figures unchanged (default behavior).')
args=parser.parse_args()
environment=os.environ.copy()
environment.setdefault('TECTONIC_CACHE_DIR',str(ROOT/'build'/'tectonic-cache'))
def run(cmd):subprocess.run(cmd,cwd=ROOT,env=environment,check=True)
if args.regenerate_figures and not args.skip_figures:
    if args.backlog_summary is None:
        parser.error('--regenerate-figures requires --backlog-summary pointing to recorded evidence/D/backlog-summary.json')
    run([sys.executable,'experiments/scripts/make_figures.py','--backlog-summary',str(args.backlog_summary.resolve()),'--out',str(ROOT/'assets')])
base=['pandoc','manuscript.md','--from=markdown','--standalone','--citeproc','--number-sections','--include-in-header=assets/header.tex','--metadata=reference-section-title:References']
run(base+['--to=latex','--output=report.tex'])
if args.pdf_engine=='tectonic':
    run(['tectonic','--keep-logs','report.tex'])
else:
    for _ in range(2):run(['xelatex','-halt-on-error','-interaction=nonstopmode','report.tex'])
run(['pandoc','manuscript.md','--from=markdown','--to=gfm+tex_math_dollars','--standalone','--citeproc','--output=report.md'])
md=(ROOT/'report.md').read_text()
md=re.sub(r'\A---\n.*?\n---\n','',md,count=1,flags=re.S).lstrip()
for name in ['indistinguishable-histories','equal-observations','promotion-backlogs']:
    md=md.replace(f'assets/{name}.pdf',f'assets/{name}.png')
def figure(m):
    caption=' '.join(html.unescape(m.group(2)).split())
    return f'![{caption}]({m.group(1)})\n\n*{caption}*'
md=re.sub(r'<figure>\s*<embed src="([^"]+)"[^>]*>\s*<figcaption[^>]*>(.*?)</figcaption>\s*</figure>',figure,md,flags=re.S)
md=md.replace('# Reproducibility and evidence ledger','# Appendix A. Reproducibility and evidence ledger').replace('# Minimal numerical examples','# Appendix B. Minimal numerical examples')
section=0;subsection=0;prefix=None;in_main=True;fence=None
lines=[]
for line in md.splitlines(keepends=True):
    marker=re.match(r'^\s*(`{3,}|~{3,})',line)
    if marker:
        token=marker.group(1)
        if fence is None:fence=token
        elif token[0]==fence[0] and len(token)>=len(fence):fence=None
        lines.append(line);continue
    if fence is None:
        heading=re.match(r'^(#{1,2}) (.+?)(\n?)$',line)
        if heading:
            level,title,ending=heading.groups()
            if level=='#':
                subsection=0
                appendix=re.match(r'Appendix ([A-Z])\.',title)
                if appendix:in_main=False;prefix=appendix.group(1)
                elif title=='References':in_main=False;prefix=None
                elif in_main:
                    section+=1;prefix=str(section)
                    line=f'# {prefix}. {title}{ending}'
            elif prefix is not None:
                subsection+=1
                line=f'## {prefix}.{subsection} {title}{ending}'
    lines.append(line)
md=''.join(lines)
source=(ROOT/'manuscript.md').read_text()
abstract=textwrap.dedent(re.search(r'^abstract: \|\n((?:  .*\n)+)',source,re.M).group(1)).strip()
author_match=re.search(r'^author: "([^"]+)"$',source,re.M)
author=(author_match.group(1)+'\n\n') if author_match else ''
date_parts=re.search(r'^date: "([^"]+)"$',source,re.M).group(1).split(' | ')
edition=f'{date_parts[1]}. {date_parts[0]}. {date_parts[2]}.'
title='# What a Virtual Clock Must Preserve\n\n## Contracts and Conformance for JavaScript Time Services\n\n'+author+edition+'\n\n## Abstract\n\n'+abstract+'\n\n'
if not md.startswith('# What a Virtual Clock'):md=title+md
(ROOT/'report.md').write_text(md)
print('Built report.pdf, report.tex, and report.md from manuscript.md.')
