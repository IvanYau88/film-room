export interface RosterEntry {
  id: string;
  name: string;
}

export type NameMatch<P extends RosterEntry = RosterEntry> =
  | { status: "resolved"; mention: string; player: P; kind: "exact" | "fuzzy" }
  | { status: "ambiguous"; mention: string; candidates: P[] }
  | { status: "unknown"; mention: string };

export function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z]/g, "");
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((row[j - 1] ?? 0) + 1, (prev[j] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** Edits tolerated for a name of this length; short names get almost none. */
function allowedEdits(a: string, b: string): number {
  return Math.floor(Math.max(a.length, b.length) / 3);
}

function fuzzyDistance(spoken: string, name: string): number | null {
  if (!spoken || !name) return null;
  const distance = levenshtein(spoken, name);
  if (distance > allowedEdits(spoken, name)) return null;
  // A different first letter is only believable for a single slip.
  if (spoken[0] !== name[0] && distance > 1) return null;
  return distance;
}

/** The whole mention, or any one of its words, can be the name ("Joel, number 4"). */
function mentionForms(mention: string): string[] {
  const whole = normalizeName(mention);
  const words = mention
    .split(/\s+/)
    .map(normalizeName)
    .filter((w) => w.length >= 2);
  return [...new Set([whole, ...words])].filter(Boolean);
}

/**
 * Resolve a spoken name against the roster. Exact matches resolve. A single
 * clearly-closest near match resolves as "fuzzy". Two equally plausible
 * players are returned as ambiguous and nothing close is unknown: the caller
 * must surface those to the reviewer rather than guess.
 */
export function matchName<P extends RosterEntry>(mention: string, roster: readonly P[]): NameMatch<P> {
  const forms = mentionForms(mention);
  if (forms.length === 0) return { status: "unknown", mention };

  // The whole mention first: "Mary Kate" is not also Mary.
  const whole = roster.filter((p) => normalizeName(p.name) === normalizeName(mention));
  const exact = whole.length > 0 ? whole : roster.filter((p) => forms.includes(normalizeName(p.name)));
  if (exact.length === 1) return { status: "resolved", mention, player: exact[0]!, kind: "exact" };
  if (exact.length > 1) return { status: "ambiguous", mention, candidates: exact };

  const scored = roster
    .map((player) => {
      const target = normalizeName(player.name);
      const distances = forms.map((f) => fuzzyDistance(f, target)).filter((d): d is number => d !== null);
      return { player, distance: distances.length ? Math.min(...distances) : null };
    })
    .filter((s): s is { player: P; distance: number } => s.distance !== null)
    .sort((a, b) => a.distance - b.distance);

  if (scored.length === 0) return { status: "unknown", mention };
  const best = scored[0]!;
  const tied = scored.filter((s) => s.distance === best.distance);
  if (tied.length === 1) return { status: "resolved", mention, player: best.player, kind: "fuzzy" };
  return { status: "ambiguous", mention, candidates: tied.map((s) => s.player) };
}

/**
 * Roster names spoken verbatim in free text, the longest first where one is inside
 * another ("Mary Kate" is not also Mary). Exact only: fuzzy matching every word would
 * turn "bar" into Bart. Compared word by word, as joined letters would turn "is a" into Isa.
 */
export function findExactMentions<P extends RosterEntry>(text: string, roster: readonly P[]): P[] {
  const spoken = text.split(/\s+/);
  const tokens = spoken.map(normalizeName);
  // "Mary-Kate" may be written as one word or as two.
  const names = roster.flatMap((player) =>
    [[player.name], player.name.split(/\s+/), player.name.split(/[\s-]+/)]
      .map((words) => words.map(normalizeName).filter(Boolean))
      .filter((words) => words.length > 0)
      .map((words) => ({ player, words })),
  );
  const found = new Set<P>();
  for (let i = 0; i < tokens.length; ) {
    const here = names.filter(({ words }) =>
      words.every(
        (word, j) =>
          word === tokens[i + j] &&
          // Punctuation inside the run means two players: "from Mary. Kate was late".
          (j === words.length - 1 || /[\p{L}\p{M}]$/u.test(spoken[i + j]!)),
      ),
    );
    const longest = Math.max(1, ...here.map((n) => n.words.length));
    for (const { player, words } of here) if (words.length === longest) found.add(player);
    i += longest;
  }
  return roster.filter((p) => found.has(p));
}
