# Card language inventory: run from the project root.
# Normalizes every card's text and pulls out each kind of construction,
# so the engine can be designed to cover all of them.
import json, re, collections, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from parse import split, cards

ICONS = [  # unify the many spellings of icons and location names
 (r'\[(com|combat)\]', '{COM}'), (r'\[(fin|finesse)\]', '{FIN}'), (r'\[(inf|influence)\]', '{INF}'), (r'\[(res|resolve)\]', '{RES}'),
 (r'\[(thr|thrust)\]', '{THRUST}'), (r'\[(par|parry)\]', '{PARRY}'), (r'\[(rip|riposte)\]', '{RIPOSTE}'),
 (r'\[(the )?(docks?)\]', '{DOCKS}'), (r'\[(the )?(forums?)\]', '{FORUMS}'), (r'\[(the )?(grand )?(bazaar|baz)\]', '{BAZAAR}'), (r'\[for\]', '{FORUMS}'),
]
def norm(t, name):
    t = t.replace('’', "'").replace('“', '"').replace('”', '"').replace(' ', ' ')
    for rx, rep in ICONS: t = re.sub(rx, rep, t, flags=re.I)
    # the card's own name (and first name) → SELF
    for n in sorted({name, name.split(' ')[0], name.split(',')[0]}, key=len, reverse=True):
        if len(n) > 3: t = re.sub(r'\b' + re.escape(n) + r"('s)?\b", lambda m: 'SELF' + ("'s" if m.group(1) else ''), t)
    t = re.sub(r'\b\d+\b', 'N', t)
    return re.sub(r'\s+', ' ', t).strip()

pieces = []  # (card, piece, normalized text)
for c in cards:
    for a in split(c):
        pieces.append((c, a, norm(a['text'], c['name'])))
json.dump([{'card': c['name'], 'kind': a['kind'], 'timing': a.get('timing'), 'header': a.get('header'),
            'text': t} for c, a, t in pieces], open('scripts/survey/pieces.json', 'w'), indent=0)
print(len(pieces), 'pieces written to scripts/survey/pieces.json')
