# Pulls every construction out of the normalized card text (pieces.json from language.py).
import json, re, collections
P = json.load(open('scripts/survey/pieces.json'))

def clauses():
    for p in P:
        t = p['text']
        pre, post = (t.split('•', 1) + [''])[:2] if '•' in t else ('', t)
        yield p, 'pre', pre.strip(' ,.')
        for s in re.split(r'(?<=[.!?])\s+(?=[A-Z(])|\bThen,?\s+', post):
            if s.strip(' .'): yield p, 'effect', s.strip(' .')

CAT = collections.defaultdict(lambda: collections.defaultdict(set))  # category -> phrase -> cards
def add(cat, phrase, card): CAT[cat][re.sub(r'\s+', ' ', phrase.strip(' ,.;:')).lower()].add(card)

TRIG = re.compile(r"\b(when|whenever|after|before|each time|the first time|at the (?:start|end|beginning) of)\b([^•.;]*?)(?=,|•|$|\.|;| if | unless )", re.I)
for p, kind, s in clauses():
    card = p['card']
    for m in TRIG.finditer(s): add('trigger', m.group(1) + m.group(2), card)
    for m in re.finditer(r"\b(until|during|for the rest of|this day|next round|end of the day|this round|this duel|this phase)\b[^•.,;]*", s, re.I): add('duration', m.group(0), card)
    for m in re.finditer(r"\b(if|while|unless|only if|as long as|except)\b[^•.;]*?(?=,|•|$|\.|;)", s, re.I): add('condition', m.group(0), card)
    for m in re.finditer(r"\btarget(?:s|ed)?\s+([^•.,;]*?)(?=\s+(?:at|with|in|who|that|•|and|to|from|equipped)\b|,|•|$|\.)", s, re.I): add('target', 'target ' + m.group(1), card)
    for m in re.finditer(r"\b(each|all|every|another|any)\s+([a-z{}\-]+(?:\s+[a-z{}\-]+){0,3}?)\s+(?=at|with|in|that|who|you|they|equipped|from|on|to|gain|draw|is|are|has|have|•|,|\.|$)", s, re.I): add('quantifier', m.group(0), card)
    for m in re.finditer(r"\b(choose|choice|may|either|instead|unless their|if they do not|if they don't|in an order of your choice|in order of initiative|initiative order)\b[^•.;]*", s, re.I): add('choice', m.group(0)[:80], card)
    for m in re.finditer(r"\b(equal or (?:lower|higher|greater|less)|(?:more|fewer|less|greater|higher|lower) than|the (?:most|fewest|least|highest|lowest)|N or (?:more|less|fewer)|strictly|tied|ties?)\b[^•.,;]{0,40}", s, re.I): add('comparison', m.group(0), card)
    for m in re.finditer(r"\b(hand|deck|discard pile|the locker|approach deck|out of play|dueling line|home|city location|city deck|city card|city discard|available|bottom|top (?:N )?cards?)\b", s, re.I): add('zone', m.group(1), card)
    for m in re.finditer(r"\b(en garde|engaged|wounded|unwounded|destroyed|controlled|uncontrolled|equipped|revealed|facedown|face-down|mustered|recruited|undamaged|ready)\b", s, re.I): add('state', m.group(1), card)
    for m in re.finditer(r"\b(performer|performing character|participant|adversary|challenger|challenged|opposing|enemy|opponent(?:'s)?|controller|owner|first player|each player|target player|you control|your)\b", s, re.I): add('role', m.group(1), card)
    for m in re.finditer(r"\b(even (?:while|if|though)|instead|cannot|can't|ignore|ignoring|copy|treat(?:ed)? as|counts? as|set (?:his|her|their|its) \S+|as if|as though|regardless|does not count|do not count|any number)\b[^•.;]{0,50}", s, re.I): add('rule-bending', m.group(0), card)
    if kind == 'pre' and p['kind'] == 'ability' and p['timing'] in ('Action', 'Technique', 'Maneuver') and s:
        add('cost-or-condition', s, card)

json.dump({c: {ph: sorted(cs) for ph, cs in d.items()} for c, d in CAT.items()}, open('scripts/survey/inventory.json', 'w'), indent=0)
for c, d in CAT.items(): print(f'{c:18s} {len(d):4d} distinct phrases')
