// ─────────────────────────────────────────────────────────────
// The game's icons (public/icons/, extracted from the Comprehensive Rulebook).
//
//   • Black icons are SVGs drawn as a CSS mask, so they take the text color:  <Icon name="combat" />
//   • Colour ones (the Resolve seal, the cost coin, faction medallions) are PNGs.
//
// Every icon is an <i class="icon" data-i="…">: styles.css maps each name to its file, so the same
// markup works from React and inside HTML strings (card rules text, tutorial text).
//
// Text from elsewhere still carries the old stand-ins, so it is converted when drawn:
//   • card rules text (SailsDB) uses tokens: [Com] [Fin] [Inf] [Thrust] [Riposte] [Parry] [The Docks] …
//   • log lines and tutorial text (the server) use glyphs: ♥ ✦ ♛ ↩ ⛨ ➹ ⚓
// `⚔` is left alone in text: the server uses it to mark Raiders and challenges, not the Combat stat.
// ─────────────────────────────────────────────────────────────
import type { ReactNode } from 'react';
import type { StatName } from '../shared/types.ts';

export type IconName =
  | 'resolve' | 'combat' | 'finesse' | 'influence' | 'crew' | 'panache' | 'initiative' | 'bearing'
  | 'riposte' | 'parry' | 'thrust'
  | 'docks' | 'forums' | 'bazaar' | 'ole' | 'gardens'
  | 'cost' | 'city';

export const ICON_TITLE: Record<IconName, string> = {
  resolve: 'Resolve', combat: 'Combat', finesse: 'Finesse', influence: 'Influence', crew: 'Crew Cap',
  panache: 'Panache', initiative: 'Initiative', bearing: 'Bearing',
  riposte: 'Riposte', parry: 'Parry', thrust: 'Thrust',
  docks: 'The Docks', forums: 'The Forums', bazaar: 'The Grand Bazaar', ole: "Ole's Inn", gardens: "Governor's Gardens",
  cost: 'Wealth cost', city: 'City of Five Sails',
};

/** One icon, sized to the text around it (1.15em). */
export function Icon({ name, title, className }: { name: IconName; title?: string | false; className?: string }) {
  return <i className={className ? `icon ${className}` : 'icon'} data-i={name} title={title === false ? undefined : title ?? ICON_TITLE[name]} aria-label={ICON_TITLE[name]} />;
}

/** A stat with its icon: <Icon/> 3. `mod` is an attachment's or effect's modifier, shown raised. */
export function StatVal({ stat, value, mod }: { stat: IconName; value: ReactNode; mod?: number }) {
  return (
    <span className={`stat s-${stat}`} title={ICON_TITLE[stat]}>
      <Icon name={stat} title={false} />{value}
      {mod ? <sup>{mod > 0 ? '+' : ''}{mod}</sup> : null}
    </span>
  );
}

/** The four character stats, in the order the cards print them. */
export const STATS: StatName[] = ['resolve', 'combat', 'finesse', 'influence'];

/** A wealth cost: the silver coin from the cards, with the number on it. */
export function Cost({ n }: { n: ReactNode }) {
  return <span className="cost-coin" title="Wealth cost">{n}</span>;
}

/** A faction's medallion. Unknown factions (and Neutral) get the Neutral compass, City cards the gold one. */
export function Medal({ faction, size }: { faction?: string; size?: number }) {
  const f = (faction ?? 'neutral').toLowerCase();
  const file = ['castille', 'eisen', 'montaigne', 'ussura', 'vodacce', 'city'].includes(f) ? f : 'neutral';
  return <img className="medal" src={`/icons/color/${file}.png`} alt={faction ?? 'Neutral'} title={faction ?? 'Neutral'}
    style={size ? { width: size, height: size } : undefined} draggable={false} />;
}

/** A location's icon, from its name (the ancillary locations aren't LocationIds, so go by name). */
export function locIcon(name: string): IconName | null {
  const n = name.toLowerCase();
  if (n.includes('dock')) return 'docks';
  if (n.includes('forum')) return 'forums';
  if (n.includes('bazaar')) return 'bazaar';
  if (n.includes('ole')) return 'ole';
  if (n.includes('garden')) return 'gardens';
  return null;
}

// ── Converting text ───────────────────────────────────────────

/** Glyphs the server writes, and the icon each stands for. */
const GLYPH: Record<string, IconName> = {
  '♥': 'resolve', '✦': 'finesse', '♛': 'influence', '↩': 'riposte', '⛨': 'parry', '➹': 'thrust', '⚓': 'initiative',
};
const GLYPH_RE = new RegExp(`[${Object.keys(GLYPH).join('')}]`, 'g');

/** SailsDB's bracket tokens (any case). Location tokens also keep the location's name. */
const TOKEN: Record<string, IconName> = {
  com: 'combat', combat: 'combat', fin: 'finesse', finesse: 'finesse', inf: 'influence', influence: 'influence',
  res: 'resolve', resolve: 'resolve', panache: 'panache', crew: 'crew', 'crew cap': 'crew', initiative: 'initiative',
  thrust: 'thrust', thr: 'thrust', riposte: 'riposte', rip: 'riposte', parry: 'parry', par: 'parry',
  'the docks': 'docks', docks: 'docks', dock: 'docks',
  'the forums': 'forums', forums: 'forums', forum: 'forums', for: 'forums',
  'the grand bazaar': 'bazaar', bazaar: 'bazaar', baz: 'bazaar',
  "ole's inn": 'ole', "governor's gardens": 'gardens',
};
const TOKEN_RE = /\[([A-Za-z' ]{2,20})\]/g;
const isLoc = (i: IconName) => ['docks', 'forums', 'bazaar', 'ole', 'gardens'].includes(i);

const iconHtml = (i: IconName) => `<i class="icon" data-i="${i}" title="${ICON_TITLE[i]}"></i>`;

/** For HTML strings (rules text, tutorial text): tokens and glyphs → icon markup. Unknown tokens are left as they are. */
export function iconizeHtml(html: string): string {
  return html
    .replace(TOKEN_RE, (all, t: string) => {
      const i = TOKEN[t.trim().toLowerCase()];
      if (!i) return all;
      return isLoc(i) ? `<span class="loc-ref">${iconHtml(i)}${ICON_TITLE[i]}</span>` : iconHtml(i);
    })
    .replace(GLYPH_RE, (g) => iconHtml(GLYPH[g]));
}

/** For plain text (log lines): the same, as React nodes. */
export function iconizeText(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let pos = 0;
  const re = new RegExp(`${TOKEN_RE.source}|${GLYPH_RE.source}`, 'g');
  for (const m of text.matchAll(re)) {
    const i = m[1] ? TOKEN[m[1].trim().toLowerCase()] : GLYPH[m[0]];
    if (!i) continue;
    if (m.index! > pos) out.push(text.slice(pos, m.index));
    out.push(<Icon key={m.index} name={i} />);
    if (m[1] && isLoc(i)) out.push(ICON_TITLE[i]);
    pos = m.index! + m[0].length;
  }
  out.push(text.slice(pos));
  return out;
}
