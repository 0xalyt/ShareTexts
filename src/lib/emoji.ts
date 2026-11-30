// ---------------------------------------------------------------------------
// emoji.ts — the shared Unicode emoji layer (DESIGN.md §7).
//
// Native Unicode reactions: no third-party artwork is distributed.
// Keep character keys stable for the wire protocol and saved messages.
// ---------------------------------------------------------------------------

/** The room's six reactions; `char` is also the stored reaction key. */
export const REACTIONS = [
  { id: 'red-heart', char: '\u{2764}\u{FE0F}', label: 'red heart' },
  { id: 'thumbs-up', char: '\u{1F44D}', label: 'thumbs up' },
  { id: 'face-with-tears-of-joy', char: '\u{1F602}', label: 'face with tears of joy' },
  { id: 'face-with-open-mouth', char: '\u{1F62E}', label: 'face with open mouth' },
  { id: 'fire', char: '\u{1F525}', label: 'fire' },
  { id: 'folded-hands', char: '\u{1F64F}', label: 'folded hands' },
] as const;

export type ReactionId = (typeof REACTIONS)[number]['id'];

const BY_ID = new Map<string, (typeof REACTIONS)[number]>(REACTIONS.map((r) => [r.id, r]));
const BY_CHAR = new Map<string, (typeof REACTIONS)[number]>(REACTIONS.map((r) => [r.char, r]));

export const reactionById = (id: string) => BY_ID.get(id);
export const reactionByChar = (char: string) => BY_CHAR.get(char);

/** Native character for an id or char key. */
export const emojiChar = (key: string): string =>
  BY_ID.get(key)?.char ?? BY_CHAR.get(key)?.char ?? key;
