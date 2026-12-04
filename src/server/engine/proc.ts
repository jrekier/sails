// ─────────────────────────────────────────────────────────────
// Processes: game logic that can pause and wait for a player.
//
// The whole game runs as ONE generator function (see flow.ts). Whenever
// the rules need a human, the code does
//
//     const answer = yield* ask(g, { player, title, buttons… });
//
// `yield` hands a Step to the runner (Game.resume), which shows a prompt
// and simply stops. When the player answers, the runner calls the
// generator's next() with the answer and the code carries on from the
// exact line where it paused, with all its local variables intact.
//
// Why generators? Card effects nest: an ability moves a character →
// that opens a Reaction window → the Reaction wounds someone → that
// opens another window… With callbacks this becomes a tangle; with
// generators it is ordinary nested function calls (`yield*`).
//
// Three kinds of Step:
//   ask     one player answers one prompt
//   askAll  several players answer at the same time (Planning, Dusk)
//   turn    High Drama: wait for the player to pick an action
// ─────────────────────────────────────────────────────────────
import type { HDAction, PromptButton, PromptView } from '../../shared/types.ts';
import type { Game } from '../Game.ts';

export interface Answer { choice: string; uuids: string[] }

export interface PromptSpec extends Omit<PromptView, 'id'> {
  player: string;
  waiting: string;                                   // what the other players see meanwhile
  validate?: (a: Answer) => string | null;           // error → ask again
  onAnswer?: (uuids: string[], choice: string) => void; // runs as soon as THIS player answers (askAll)
}

export type Step =
  | { kind: 'ask'; prompt: PromptSpec }
  | { kind: 'askAll'; prompts: PromptSpec[] }
  | { kind: 'turn'; player: string };

/** A generator that may pause on Steps and finally returns T. */
export type Proc<T = void> = Generator<Step, T, any>;

// ── Helpers that every rule and card script uses ─────────────

/** Ask one player; returns their answer (already validated). */
export function* ask(spec: PromptSpec): Proc<Answer> {
  return yield { kind: 'ask', prompt: spec };
}

/** Ask several players at once; answers come back in the same order. */
export function* askAll(specs: PromptSpec[]): Proc<Answer[]> {
  if (specs.length === 0) return [];
  return yield { kind: 'askAll', prompts: specs };
}

/** High Drama: wait until `player` chooses an action. */
export function* turn(player: string): Proc<HDAction> {
  return yield { kind: 'turn', player };
}

/** Pick one of several buttons. */
export function* choose(g: Game, player: string, title: string, buttons: PromptButton[], text?: string): Proc<string> {
  const a = yield* ask({ player, title, text, buttons, waiting: `Waiting for ${g.player(player)?.name ?? 'a player'}: ${title}` });
  return a.choice;
}

/** Yes / no. */
export function* confirm(g: Game, player: string, title: string, text?: string, yes = 'Yes', no = 'No'): Proc<boolean> {
  return (yield* choose(g, player, title, [{ id: 'yes', label: yes, primary: true }, { id: 'no', label: no }], text)) === 'yes';
}

/**
 * Pick cards. Returns the chosen uuids (empty when `optional` and the
 * player declines). Never asks when the choice is forced.
 */
export function* pickCards(g: Game, player: string, title: string, uuids: string[], opts: { min?: number; max?: number; text?: string; optional?: boolean; okLabel?: string; reveal?: PromptView['reveal'] } = {}): Proc<string[]> {
  const min = opts.min ?? 1, max = opts.max ?? 1;
  if (uuids.length === 0) return [];
  if (!opts.optional && !opts.reveal && uuids.length === min && min === max) return [...uuids]; // only one way to choose
  const a = yield* ask({
    player, title, text: opts.text, reveal: opts.reveal,
    select: { uuids, min: opts.optional ? 0 : min, max },
    buttons: [{ id: 'ok', label: opts.okLabel ?? 'Choose', primary: true }, ...(opts.optional ? [{ id: 'skip', label: 'Skip' }] : [])],
    waiting: `Waiting for ${g.player(player)?.name ?? 'a player'}: ${title}`,
    validate: ({ choice, uuids: got }) => {
      if (choice === 'skip') return null;
      if (got.some((u) => !uuids.includes(u))) return 'You cannot choose that card';
      if (got.length < min || got.length > max) return min === max ? `Choose ${min}` : `Choose ${min} to ${max}`;
      return null;
    },
  });
  return a.choice === 'skip' ? [] : a.uuids;
}
