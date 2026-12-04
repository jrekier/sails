import json, re, collections
rows=json.load(open('scripts/survey/survey.json'))
WEIRD=re.compile(r'\bcopy\b|\bmuster\b|from out of play|out of play|set (his|her|their) \[|even while engaged|final strike|play target \w+ from an opponent|take control|swap|exchange|instead of|choose one of the outermost|cannot be (destroyed|moved)|counts? as|treat',re.I)
M=[ # (key, title)
 ('M1','Card Actions + effect library'),
 ('M2','Scheme effects'),
 ('M3','Duel abilities (Techniques, Maneuvers)'),
 ('M4','Constant effects & modifiers'),
 ('M5','Triggers (Reactions, Forced) & lasting effects'),
 ('M6','"Would…" replacement & cancel'),
 ('M7','Long tail: one-off mechanics'),
]
ORDER={k:i for i,(k,_) in enumerate(M)}
def needs(r):
    f=set(r['features']); b=set(r['blocks']); t=r['text']; n=set()
    if not t: return n
    if f & {'actions (cost • effect)','targeting','performer requirements (trait / en garde)','City/Home restriction'}: n.add('M1')
    if 'scheme effects' in f: n.add('M2')
    if 'duel: Techniques/Maneuvers' in f or b & {'threat','combat values ±','gamble','lethal','intervene / refuse','issue challenge'}: n.add('M3')
    if 'constant (static) effects' in f or b & {'restriction (cannot)','gain trait','count-based ("for each")','cost change','stat ±'}: n.add('M4')
    if 'triggers: Reaction/Forced' in f or 'lasting effects (until / during)' in f: n.add('M5')
    if 'replacement ("would… instead")' in f or re.search(r'\bcancel\b|\bignore\b',t,re.I): n.add('M6')
    if WEIRD.search(re.sub(r'\([^)]*\)','',t)): n.add('M7')  # ignore reminder text in parentheses
    return n
# what works today: keywords only, plain stat lines, equip restrictions only
TODAY=re.compile(r'^((Brute|Negotiable|Wealth|Offhand|Unlimited)\b[^.]*\.?\s*(\([^)]*\))?\s*|[+-]\d \w+\.\s*)*$')
total_plays=sum(r['decks'] for r in rows)
cum=0; covered=set()
stage={}
for r in rows:
    n=needs(r)
    if not r['text'] or (not r['timings'] and not n): stage[r['id']]='M0'
    else: stage[r['id']]=max(n, key=lambda k:ORDER[k]) if n else 'M1'
    r['needs']=sorted(n); r['stage']=stage[r['id']]
cnt=collections.Counter(stage.values())
print('cards by last milestone needed:', dict(sorted(cnt.items())))
print('\ncumulative coverage of real play (card appearances in 117 decks + City Deck in every game):')
acc_cards=0; acc_plays=0
for k,title in [('M0','Works today')]+M:
    sel=[r for r in rows if r['stage']==k]
    acc_cards+=len(sel); acc_plays+=sum(r['decks'] for r in sel)
    print(f"  {k} {title:48s} +{len(sel):3d} cards  → {acc_cards:3d} cards, {100*acc_plays/total_plays:5.1f}% of play")
json.dump(rows,open('scripts/survey/survey.json','w'),indent=0)
# how many cards need each milestone at all
need_any=collections.Counter(k for r in rows for k in r['needs'])
print('\ncards needing each milestone at all:', dict(sorted(need_any.items())))

# ── Final build order (best coverage per effort) ─────────────
FINAL=[('M1','1','Card Actions + effect library',3),('M5','2','Triggers & lasting effects',3),('M3','3','Duel abilities',2),
       ('M4','4','Constant effects & modifiers',2),('M2','5','Scheme effects',1),('M6','6','Replacement & cancel',2),('M7','7','Long tail',3)]
done=set(); sessions=0; acc=0; summary=[]
for r in rows: r['ready']='0' if r['stage']=='M0' else None
for key,num,title,eff in FINAL:
    done.add(key); sessions+=eff
    for r in rows:
        if r['ready'] is None and set(r['needs'] or ['M1'])<=done: r['ready']=num
    sel=[r for r in rows if r['ready']==num]
    acc+=sum(r['decks'] for r in sel)
    summary.append({'num':num,'key':key,'title':title,'effort':eff,'sessions':sessions,'cards':len(sel),
                    'cumCards':sum(1 for r in rows if r['ready'] and r['ready']<=num),'coverage':round(100*(acc)/total_plays,1),
                    'examples':[(r['name'],r['decks']) for r in sorted(sel,key=lambda r:-r['decks'])[:8]]})
json.dump(rows,open('scripts/survey/survey.json','w'),indent=0)
json.dump(summary,open('scripts/survey/summary.json','w'),indent=1)
print()
for s_ in summary: print(f"{s_['num']} {s_['title']:32s} +{s_['cards']:3d} → {s_['cumCards']:3d} cards {s_['coverage']:5.1f}% (~{s_['sessions']} sessions)  e.g. {', '.join(n for n,_ in s_['examples'][:5])}")
