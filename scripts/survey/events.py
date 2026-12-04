# Clusters every trigger phrase into the game event it listens for.
import json, re, collections
I = json.load(open('scripts/survey/inventory.json'))
EVENTS = [  # (event, family, regex) — first match wins
 ('phase start/end', 'Phases', r'(start|end|beginning) of (dawn|planning|high drama|plunder|dusk|the day)|end of the day'),
 ('challenge issued', 'Duels', r'issues? (a )?challenge|challenge is issued|is challenged|issued by'),
 ('challenge accepted', 'Duels', r'accept'),
 ('challenge refused', 'Duels', r'refus'),
 ('intervene', 'Duels', r'interven'),
 ('duel starts', 'Duels', r'duel occurs|first round|following duel'),
 ('round starts / ends', 'Duels', r'round (ends|begins)|round of the duel begins|end of (the|your|the adversary\'s) (next )?round|start of the adversary|next round begins'),
 ('combat card announced / played', 'Duels', r'combat card|announces their combat|plays a combat|played during a duel|plays the chosen card'),
 ('gamble', 'Duels', r'gambl'),
 ('technique / maneuver announced or performed', 'Duels', r'technique|maneuver'),
 ('adversary destroyed / duel ends', 'Duels', r'adversary is destroyed|adversary was destroyed|destroys their adversary|duel ends|duel would end|after a duel|resolve your wounds'),
 ('moved / would be moved', 'Movement', r'\bmov(e|es|ed|ing)\b'),
 ('pressure / claim', 'Locations', r'pressur|claim'),
 ('renown added / moved / collected', 'Locations', r'renown'),
 ('wounded / would be wounded', 'Wounds & destruction', r'wound'),
 ('destroyed', 'Wounds & destruction', r'destroy'),
 ('sent to the Locker / discard', 'Zones', r'locker|discard pile|enters a discard|put in the discard'),
 ('card revealed', 'Cards', r'reveal'),
 ('equip', 'Cards', r'equip'),
 ('recruit / muster / parley / enters play', 'Cards', r'recruit|muster|parley|enters play'),
 ('paying costs', 'Abilities', r'cost|paying for'),
 ('ability or card targets', 'Abilities', r'target|choosing targets'),
 ('ability announced / played / resolves', 'Abilities', r'announce|is played|card is played|after playing|resolves|perform|sorcerer ability|sorcery'),
 ('engaged / en garde', 'States', r'engage|en garde'),
 ('player passes', 'Turns', r'passes'),
 ('search / discard due to effect', 'Abilities', r'search|discards a card'),
]
RX = [(e, f, re.compile(r, re.I)) for e, f, r in EVENTS]
MOMENT = lambda ph: 'before' if ph.startswith('before') else 'would' if ' would ' in f' {ph} ' else 'after' if ph.startswith('after') else 'at' if ph.startswith('at ') else 'when'
out = collections.defaultdict(lambda: {'phrases': [], 'cards': set(), 'moments': collections.Counter(), 'family': ''})
unclustered = []
for ph, cards in I['trigger'].items():
    for e, f, rx in RX:
        if rx.search(ph):
            o = out[e]; o['family'] = f; o['phrases'].append(ph); o['cards'] |= set(cards); o['moments'][MOMENT(ph)] += 1
            break
    else: unclustered.append((ph, cards))
res = [{'event': e, 'family': o['family'], 'cards': len(o['cards']), 'phrases': len(o['phrases']), 'moments': dict(o['moments']),
        'examples': o['phrases'][:6], 'cardList': sorted(o['cards'])} for e, o in out.items()]
res.sort(key=lambda r: (r['family'], -r['cards']))
json.dump({'events': res, 'unclustered': unclustered}, open('scripts/survey/events.json', 'w'), indent=1)
for r in res: print(f"{r['family']:22s} {r['event']:44s} {r['cards']:3d} cards {r['phrases']:3d} wordings  moments={r['moments']}")
print('\nUNCLUSTERED:', unclustered)
