# Writes docs/card-survey.csv (one row per card) and prints coverage figures.
# Run from the project root after classify.py and roadmap.py.
import json, csv, re, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from parse import split, cards

rows = json.load(open('scripts/survey/survey.json'))
NAMES = {'M1': 'Card Actions', 'M5': 'Triggers', 'M3': 'Duel abilities', 'M4': 'Constants', 'M2': 'Schemes', 'M6': 'Replacement', 'M7': 'Long tail'}
NUM = {'M1': 1, 'M5': 2, 'M3': 3, 'M4': 4, 'M2': 5, 'M6': 6, 'M7': 7}

# 1. The per-card table
rows.sort(key=lambda r: (int(r['ready']), -r['decks'], r['name']))
os.makedirs('docs', exist_ok=True)
with open('docs/card-survey.csv', 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(['name', 'type', 'faction', 'set', 'decks_using_it', 'in_current_city_deck', 'fully_automated_after_milestone',
                'milestones_needed', 'abilities', 'effect_blocks', 'status', 'text'])
    for r in rows:
        w.writerow([r['name'], r['type'], r['faction'], r['set'], 'every game' if r['inCityDeck'] else r['decks'],
                    'yes' if r['inCityDeck'] else '', r['ready'],
                    ' + '.join(f"{NUM[k]} {NAMES[k]}" for k in sorted(r['needs'], key=lambda k: NUM[k])),
                    ', '.join(f"{v} {k}" for k, v in r['timings'].items()), '; '.join(r['blocks']), 'manual', r['text']])
print(f'docs/card-survey.csv: {len(rows)} cards')

# 2. Partial automation: share of abilities in play that work after each milestone
by_id = {r['id']: r for r in rows}
WEIRD = re.compile(r'\bcopy\b|\bmuster\b|out of play|set (his|her|their) \[|even while engaged|final strike|play target \w+ from an opponent|take control|swap|exchange|instead of|cannot be (destroyed|moved)|counts? as|treat', re.I)
def need(a, ctype):
    t = re.sub(r'\([^)]*\)', '', a['text']); n = set()
    if a['kind'] == 'keyword': return None
    if a['kind'] == 'ability':
        n |= {'M1', {'Action': 'M1', 'Reaction': 'M5', 'Forced': 'M5', 'Technique': 'M3', 'Maneuver': 'M3'}[a['timing']]}
    elif ctype == 'scheme': n.add('M2')
    elif re.match(r'^(when|after|at the (start|end|beginning)|the first time)\b', t, re.I): n.add('M5')
    else: n.add('M4')
    if re.search(r'\buntil\b|\bduring\b|next round', t, re.I): n.add('M5')
    if re.search(r'\bwould\b|\binstead\b|\bcancel\b|\bignore\b', t, re.I): n.add('M6')
    if WEIRD.search(t): n.add('M7')
    return n
ab = [(need(a, c['type']), by_id[c['id']]['decks']) for c in cards for a in split(c)]
ab = [(n, w) for n, w in ab if n is not None]
total = sum(w for _, w in ab); done = set()
print(f'{len(ab)} ability pieces; share of abilities-in-play automated after each milestone:')
for k in ['M1', 'M5', 'M3', 'M4', 'M2', 'M6', 'M7']:
    done.add(k)
    print(f'  {NUM[k]} {NAMES[k]:15s} {100 * sum(w for n, w in ab if n <= done) / total:5.1f}%')
