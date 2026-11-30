// ─────────────────────────────────────────────────────────────
// Download every card from SailsDB into data/cards.json.
//
//   npm run import-cards
//
// It also runs automatically during `npm run build`, so each deploy
// on Railway picks up new cards and errata. If SailsDB is down, the
// previous data/cards.json is kept and the build still succeeds.
// Card IMAGES are not downloaded: the game links to SailsDB's image
// host, just as SailsDB itself does.
// ─────────────────────────────────────────────────────────────
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { SAILSDB_API, buildCityDeck, toCardDef, type SailsCard } from '../src/server/sailsdb.ts';

// CARDS_FILE lets tests write somewhere else.
const OUT = process.env.CARDS_FILE ? new URL(`file://${process.env.CARDS_FILE}`) : new URL('../data/cards.json', import.meta.url);

async function getJson<T>(url: string, tries = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      // SailsDB runs on a free host that can take ~30s to wake up.
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return (await res.json()) as T;
    } catch (e) {
      if (attempt >= tries) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function main() {
  console.log(`Fetching card list from ${SAILSDB_API} …`);
  const list = await getJson<SailsCard[]>(`${SAILSDB_API}/cards`);
  console.log(`${list.length} cards listed. Fetching details …`);

  // Fetch details 4 at a time: fast, but polite to a small server.
  const full: SailsCard[] = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const c = list[next++];
      full.push(await getJson<SailsCard>(`${SAILSDB_API}/cards/${c.id}`));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  full.sort((a, b) => a.name.localeCompare(b.name));

  const cards = full.map(toCardDef);
  const cityDeck = buildCityDeck(full);
  const locations = Object.fromEntries(
    cards.filter((c) => c.type === 'location').map((c) => [c.name, c.image]),
  );

  mkdirSync(new URL('./', OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ importedAt: new Date().toISOString(), source: SAILSDB_API, cityDeck, locations, cards }));
  console.log(`Saved ${cards.length} cards (City Deck: ${cityDeck.length} cards) to data/cards.json`);
  if (cityDeck.length !== 30) console.warn(`⚠ City Deck has ${cityDeck.length} cards, expected 30`);
}

main().catch((e) => {
  console.warn(`⚠ Could not import from SailsDB: ${e.message}`);
  console.warn(existsSync(OUT) ? 'Keeping the existing data/cards.json.' : 'No card data yet: the game will use placeholder cards.');
  process.exit(0); // never fail the build over this
});
