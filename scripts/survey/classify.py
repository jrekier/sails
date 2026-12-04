# Card survey: run from the project root:
#   python3 scripts/survey/classify.py && python3 scripts/survey/roadmap.py && python3 scripts/survey/export.py
# Reads data/cards.json (npm run import-cards) and popularity.txt (card usage in
# SailsDB public decks, Nov 2026). Roadmap: https://claude.ai/artifact/EHo64vQToNiX9GA9gYciyf
import json, re, collections
import sys, os; sys.path.insert(0, os.path.dirname(__file__))
from parse import split, cards, plain
d=json.load(open('data/cards.json'))
pop={}
for tok in open('scripts/survey/popularity.txt').read().strip().split(','):
    p,dk,cp=tok.split(':'); pop[p]=(int(dk),int(cp))
city_now=set(d['cityDeck'])
def plays(c):
    if c['id'] in city_now: return 117  # in every game
    return pop.get(c['id'][:6],(0,0))[0]

# Effect building blocks: (name, regex) applied to ability/constant text (lowercased)
B=[
 ('wound',            r'\bwound(s)? (the |target |a |each |an |your |that |them|him|her|all|another|one|\w+ )|\bwound (the )?adversary|\bwound them|\bsuffers? .*wound'),
 ('heal',             r'\bheal|\bremove (a|\d|all) wounds?'),
 ('engage',           r'\bengage (target|the|an?|each|all|that|them|their|enemy|another)|\bmay engage\b'),
 ('ready (en garde)', r'(^|\. |• )en garde (target|another|your|all|each|a |that|them)|\bbecomes? en garde|\bready\b'),
 ('move character',   r'\bmove (your|target|them|him|her|that|another|a character|an? (enemy|opposing)|[A-Z]|\w+ to)(?!.*renown)'),
 ('renown: add',      r'\badd (a |another |\d+ |two |one )?renown'),
 ('renown: move/remove/spend', r'(move|remove|spend|lose)s? (a |\d+ |one |that )?renown'),
 ('claim / uncontrol',r'\bclaim|\buncontrolled\b'),
 ('draw',             r'\bdraws? (a|\d|one|two|three|cards?)'),
 ('discard (effect)', r'\bdiscards? (target|a card at random|their|each|\d|two|an? (attachment|available))'),
 ('destroy',          r'\bdestroy'),
 ('issue challenge',  r'\bissue[sd]? .{0,30}challenge'),
 ('threat',           r'\bthreat'),
 ('combat values ±',  r'[+-]\d+ ?\[(riposte|parry|thrust|rip|par|thr)\]|\[(riposte|parry|thrust)\] .{0,10}(\+|-)\d'),
 ('stat ±',           r'[+-]\d+ ?\[(com|fin|inf|res|combat|finesse|influence|resolve)\]|gains? [+-]\d'),
 ('panache / hand size', r'\bpanache'),
 ('recruit / equip',  r'\brecruit|\bequip (this|target|it|an?)'),
 ('to hand / search', r'into your hand|\bsearch|\blook at|return .{0,30}to (your|their) hand'),
 ('city deck / city cards', r'city card|top card of the city deck|reveal(s|ed)? the top'),
 ('locker / out of play', r'the locker|out of play'),
 ('deck manipulation',r'\bsink|bottom of|top of (your|their|the)|\bshuffle'),
 ('gamble',           r'\bgambl'),
 ('lethal',           r'\blethal'),
 ('intervene / refuse', r'interven|refuse'),
 ('cost change',      r'[+-]\d+ cost|\bcosts? (\d|one|two) (less|more)|\bparley'),
 ('first player',     r'first player'),
 ('gain trait',       r'\bgains? (the )?[A-Z][a-z]+(?! \[)\b(?! [+-])'),
 ('restriction (cannot)', r'\bcannot|\bcan\'t'),
 ('cancel / replace ("would", "instead")', r'\bwould\b|\binstead\b|\bcancel|\bignore'),
 ('opponent chooses', r'\bif they do not\b|\bthey may\b|\bopponent (may|chooses)'),
 ('copy',             r'\bcopy'),
 ('count-based ("for each")', r'for each'),
]
BRX=[(n,re.compile(r) if n=='gain trait' else re.compile(r,re.I)) for n,r in B]  # 'gain trait' is case-sensitive

TRIG=[
 ('when revealed',      r'when (this card is|it is) revealed|is revealed'),
 ('phase start/end',    r'\bat the (start|end|beginning) of (planning|high drama|plunder|dusk|dawn|the day|a duel|the duel|your round|each)|\bend of the day'),
 ('duel events',        r'duel|challenge|round|gambl|combat card'),
 ('move / claim events',r'\bmove[sd]?\b|\bclaim'),
 ('wound / destroy events', r'\bwound|destroy'),
 ('renown events',      r'renown'),
 ('play / recruit / equip events', r'\bplay|recruit|equip|muster'),
]
TRX=[(n,re.compile(r,re.I)) for n,r in TRIG]
DUR=re.compile(r'\buntil\b|\bduring\b|this day|end of the day|next round|for the rest',re.I)

rows=[]; block_cards=collections.defaultdict(set); block_plays=collections.Counter()
feature_cards=collections.defaultdict(set)
for c in cards:
    pieces=split(c); P=plays(c)
    blocks=set(); feats=set(); timings=collections.Counter()
    for a in pieces:
        txt=a['text']
        if a['kind']=='keyword':
            feats.add('keywords'); continue
        for n,rx in BRX:
            if rx.search(txt): blocks.add(n)
        if a['kind']=='ability':
            timings[a['timing']]+=1
            t=a['timing']
            if t in ('Action',): feats.add('actions (cost • effect)')
            if t in ('Reaction','Forced'):
                feats.add('triggers: Reaction/Forced')
                trig=a['cost'] or a['effect']
                for n,rx in TRX:
                    if rx.search(trig): feats.add('trigger on '+n)
            if t in ('Technique','Maneuver'): feats.add('duel: Techniques/Maneuvers')
            if a['enGarde'] or a['traitReq']: feats.add('performer requirements (trait / en garde)')
            if a['place']: feats.add('City/Home restriction')
        else:
            # Unlabeled "When…/After…/At the end of…" sentences are triggers too (e.g. Severing Arc).
            if re.match(r'^(when|after|at the (start|end|beginning)|the first time)\b',txt,re.I) and c['type']!='scheme':
                feats.add('triggers: Reaction/Forced')
            if c['type']=='scheme': feats.add('scheme effects')
            elif re.search(r'^(while|if|during|as long|each|equipped|this card|.* (gains?|has|have) )|cannot|\+\d|-\d',txt,re.I): feats.add('constant (static) effects')
            else: feats.add('constant (static) effects')
        if DUR.search(txt): feats.add('lasting effects (until / during)')
        if re.search(r'\bwould\b|\binstead\b',txt,re.I): feats.add('replacement ("would… instead")')
        if re.search(r'\btarget',txt,re.I): feats.add('targeting')
    for b in blocks: block_cards[b].add(c['id']); block_plays[b]+=P
    for f in feats: feature_cards[f].add(c['id'])
    rows.append({'id':c['id'],'name':c['name'],'type':c['type'],'deck':c.get('deck'),'faction':c.get('faction'),'set':c.get('set'),
                 'decks':plays(c),'inCityDeck':c['id'] in city_now,'timings':dict(timings),'blocks':sorted(blocks),'features':sorted(feats),
                 'text':plain(c.get('text'))})
json.dump(rows,open('scripts/survey/survey.json','w'),indent=0)
print('BLOCKS (cards, weighted plays):')
for n,_ in B: print(f"  {len(block_cards[n]):4d} cards  {block_plays[n]:6d} plays  {n}")
print('FEATURES:')
for f,s in sorted(feature_cards.items(), key=lambda x:-len(x[1])): print(f"  {len(s):4d}  {f}")
