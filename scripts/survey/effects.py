# Every effect verb used on the cards, with the objects and qualifiers it appears with.
import json, re, collections
P = json.load(open('scripts/survey/pieces.json'))
VERBS = {  # primitive: regex of its wordings
 'wound': r'\bwounds?\b(?! (?:equal|than))|suffers? .{0,12}wounds?|takes? the threat as wounds',
 'heal': r'\bheals?\b|remove (?:a|N|all|one) wounds?',
 'engage': r'\bengages?\b(?! from)',
 'en garde (ready)': r'\ben garde\b(?= (?:target|another|your|all|each|a |that|them|it|SELF|the))|\ben gardes?\b(?= \w+ (?:character|performer))|becomes? en garde',
 'move character': r'\bmoves?\b(?! a renown| renown| N renown)',
 'add Renown': r'\badds? (?:a |another |N |two |one )?renown|add renown',
 'move / remove / spend / lose Renown': r'(?:move|remove|spend|lose|discard)s? (?:a |all |N |one |that |any )?renown',
 'collect / gain Renown': r'\b(?:collect|gain)s? .{0,20}renown',
 'claim': r'\bclaims?\b',
 'make uncontrolled': r'becomes? uncontrolled',
 'pressure': r'\bpressures?\b(?! occurs)',
 'draw': r'\bdraws?\b',
 'discard from hand': r'\bdiscards? (?:a card|N cards?|your hand|two|one|their hand|a random|cards)',
 'discard a card in play': r'\bdiscards? (?:target|an? (?:attachment|available|equipped)|this card|all city|it)',
 'destroy': r'\bdestroys?\b',
 'send to the Locker': r'(?:send|put)s? .{0,40}(?:to|into|in) the locker',
 'return / put into hand': r'(?:put|return|add)s? .{0,40}into (?:your|their) hand|to (?:your|their) hand',
 'search a deck': r'\bsearch',
 'look at hidden cards': r'\blooks? at\b',
 'reveal': r'\breveals?\b',
 'sink / shuffle / reorder deck': r'\bsinks?\b|\bshuffle|in any order|on top of|bottom of',
 'issue a challenge': r'\bissues? (?:a |an |them a )?(?:\{\w+\} )?challenge',
 'add / remove threat': r'\bthreat\b',
 'combat value ±': r'[+-][NX] ?\{(?:RIPOSTE|PARRY|THRUST)\}',
 'stat ±': r'[+-][NX] ?\{(?:COM|FIN|INF|RES)\}|gains? [+-]N|[+-]N (?:cost|panache)',
 'gain / lose a trait or keyword': r'\bgains? (?:the )?(?:[A-Z][a-z]+|lethal|negotiable|wealth)\b(?! \{| [+-])|\bloses? (?:all )?traits?',
 'gamble': r'\bgambles?\b',
 'equip / attach': r'\bequips?\b(?! to your| only)',
 'recruit': r'\brecruits?\b',
 'muster': r'\bmusters?\b',
 'play a card from elsewhere': r'\bplay (?:target|a|it|this)\b.{0,40}(?:from|ignoring|paying)',
 'cancel': r'\bcancels?\b',
 'ignore / prevent': r'\bignores?\b|\bprevents?\b|\bnot taken\b',
 'reduce / increase an amount': r'\breduce|\bincrease|\binstead\b',
 'copy': r'\bcop(?:y|ies)\b',
 'swap / exchange': r'\bswap|exchange',
 'take control': r'take control|gains? control|under your control',
 'set a value': r'\bset (?:his|her|their|its|the)\b|as equal to|equal to (?:his|her|their)',
 'add City cards': r'(?:add|deal|put|reveal)s? (?:a |the top |N )?(?:city cards?|cards? from the city deck)',
 'first player / initiative': r'first player|initiative',
 'end a duel / skip': r'\bend(?:s)? the duel|duel ends|skip',
 'flip / facedown': r'facedown|face-down|face down|\bflip',
 'restrict ("cannot")': r'\bcannot\b|\bcan\'t\b|\bmay not\b|\bonly .{0,30} can\b',
 'permit ("may… even")': r'\beven (?:while|if|though)\b|\bmay (?:intervene|parley|move|equip|use)\b',
}
RX = {k: re.compile(v, re.I) for k, v in VERBS.items()}
hits = collections.defaultdict(lambda: {'cards': set(), 'examples': []})
none = []
for p in P:
    if p['kind'] == 'keyword' or not p['text']: continue
    found = False
    for k, rx in RX.items():
        if rx.search(p['text']):
            found = True; h = hits[k]; h['cards'].add(p['card'])
            if len(h['examples']) < 5: h['examples'].append(f"{p['card']}: {p['text'][:110]}")
    if not found: none.append(f"{p['card']} [{p['kind']}]: {p['text'][:140]}")
res = sorted(({'effect': k, 'cards': len(v['cards']), 'examples': v['examples'], 'cardList': sorted(v['cards'])} for k, v in hits.items()), key=lambda r: -r['cards'])
json.dump({'effects': res, 'unmatched': none}, open('scripts/survey/effects.json', 'w'), indent=1)
for r in res: print(f"{r['cards']:4d}  {r['effect']}")
print(f'\n{len(none)} pieces matched no effect:')
for n in none[:60]: print('  ', n)
