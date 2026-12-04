// What the "end this game" button says, in the lobby and at the table.
import type { LobbyGame } from '../shared/types.ts';

/**
 * What "ending" a game means, as the button reads. Mirrors the server's 'game:end':
 * a practice game is simply ended, a game waiting for an opponent is cancelled,
 * a game against a friend is conceded, and a finished one is removed from your list.
 */
export function endLabel(g: LobbyGame | undefined): { label: string; confirm: string | null } | null {
  if (!g) return null;
  if (g.winner) return { label: 'Remove', confirm: null };
  if (g.mode !== 'friend') return { label: 'End game', confirm: 'End this practice game? It will be deleted.' };
  if (!g.started) return { label: 'Cancel game', confirm: 'Cancel this game? Nobody has joined yet.' };
  return { label: 'Concede', confirm: 'Concede this game? Your opponent wins.' };
}
