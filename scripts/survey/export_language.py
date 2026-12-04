"""Write docs/card-language.csv: every event and effect the card language uses.

Run after language.py, events.py and effects.py. One row per mechanic:
  kind     - "event" or "effect"
  family   - grouping (events only)
  name     - the mechanic
  moments  - before/would/when/after/at (events only)
  cards    - how many cards use it
  examples - every card that uses it, so you can find them when building it
"""
import csv, json, os

HERE = os.path.dirname(__file__)
events = json.load(open(os.path.join(HERE, 'events.json')))['events']
effects = json.load(open(os.path.join(HERE, 'effects.json')))['effects']
order = ['before', 'would', 'when', 'after', 'at']

out = os.path.join(HERE, '..', '..', 'docs', 'card-language.csv')
with open(out, 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(['kind', 'family', 'name', 'moments', 'cards', 'examples'])
    for e in events:
        w.writerow(['event', e['family'], e['event'],
                    '/'.join(m for m in order if m in e['moments']),
                    e['cards'], '; '.join(e['cardList'])])
    for e in effects:
        w.writerow(['effect', '', e['effect'], '', e['cards'], '; '.join(e['cardList'])])
print(f'wrote {len(events)} events and {len(effects)} effects to docs/card-language.csv')
