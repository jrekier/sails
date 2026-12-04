import json, re, collections
d=json.load(open('data/cards.json')); cards=d['cards']
def plain(t): return re.sub(r'\s+',' ',re.sub(r'<[^>]+>',' ',t or '').replace('&lt;','<').replace('&gt;','>').replace('&amp;','&')).strip()
TIMINGS=['Action','Reaction','Forced','Technique','Maneuver']
HDR=re.compile(r'<b>\s*((?:En Garde\s+)?(?:[A-Z][a-z]+\s+){0,3}?(?:City\s+|Home\s+)?(?:Action|Reaction|Forced|Technique|Maneuver))\s*(?::\s*</b>|</b>\s*:)')
PLAIN_HDR=re.compile(r'^((?:En Garde\s+)?(?:[A-Z][a-z]+\s+){0,3}?(?:City\s+|Home\s+)?(?:Action|Reaction|Forced|Technique|Maneuver))\s*:\s*(.*)$')
KW=re.compile(r'^(Brute|Negotiable|Wealth|Offhand|Unlimited)\b')
def split(c):
    t=(c.get('text') or '').replace('<\\b>','</b>')
    # scheme: above/below bar
    parts=re.split(r'\[BAR\]',t)
    out=[]
    for pi,part in enumerate(parts):
        pos=[(m.start(),m.end(),m.group(1)) for m in HDR.finditer(part)]
        pre=part[:pos[0][0]] if pos else part
        pre_p=re.sub(r'\s*\([^)]*\)','',plain(pre)).strip()  # drop reminder text in parentheses
        if pre_p:
            for chunk in re.split(r'(?<=[.)])\s+(?=[A-Z])', pre_p):
                chunk=chunk.replace('</>','').strip()
                # Unbolded or malformed headers (e.g. SailsDB typo "Maneuver:</>") are still abilities.
                hm=PLAIN_HDR.match(chunk)
                if hm:
                    h=hm.group(1); body=hm.group(2).strip(); timing=h.split()[-1]
                    cost,eff=(body.split('•',1)+[''])[:2] if '•' in body else ('',body)
                    out.append({'kind':'ability','timing':timing,'header':h,'text':body,'cost':cost.strip(),'effect':eff.strip(),
                                'enGarde':h.startswith('En Garde'),'place':'City' if ' City ' in f' {h} ' else ('Home' if ' Home ' in f' {h} ' else None),
                                'traitReq':[w for w in h.split() if w not in ('En','Garde','City','Home',timing)]})
                    continue
                k=KW.match(chunk)
                if k and chunk[k.end():].strip(' .—-'):
                    # "Negotiable En Garde — Astrid gains…": keyword, then a separate rule
                    out.append({'kind':'keyword','timing':None,'header':None,'text':k.group(1)})
                    chunk=chunk[k.end():].strip(' .—-'); k=None
                kind='keyword' if k else ('scheme-effect' if (c['type']=='scheme' and len(parts)>1 and pi==0) else 'constant')
                out.append({'kind':kind,'timing':None,'header':None,'text':chunk})
        for i,(s,e,h) in enumerate(pos):
            end=pos[i+1][0] if i+1<len(pos) else len(part)
            body=plain(part[e:end])
            timing=h.split()[-1]
            cost,eff=(body.split('•',1)+[''])[:2] if '•' in body else ('',body)
            out.append({'kind':'ability','timing':timing,'header':h,'text':body,'cost':cost.strip(),'effect':eff.strip(),
                        'enGarde':h.startswith('En Garde'),'place':'City' if ' City ' in f' {h} ' else ('Home' if ' Home ' in f' {h} ' else None),
                        'traitReq':[w for w in h.split() if w not in ('En','Garde','City','Home',timing)]})
    return out
if __name__=='__main__':
    import random; random.seed(3)
    allab=[(c,a) for c in cards for a in split(c)]
    print(len(allab),'ability pieces;', collections.Counter(a['kind'] for c,a in allab))
    abil=[(c,a) for c,a in allab if a['kind']=='ability']
    for c,a in random.sample(abil,25): print(f"- [{a['header']}] {c['name']}: cost<{a['cost'][:60]}> eff<{a['effect'][:150]}>")
    print('---- constants sample')
    cons=[(c,a) for c,a in allab if a['kind'] in ('constant','scheme-effect')]
    for c,a in random.sample(cons,25): print(f"- ({c['type']}/{a['kind']}) {c['name']}: {a['text'][:150]}")
