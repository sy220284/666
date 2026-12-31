import type { DatabaseSync } from 'node:sqlite';
import { memoryTerms } from './story-excerpts.js';

// Concept expansion uses author-declared equivalence and grounded story anchors.
// Links are used for ranking; neither dictionary notes nor entity data are returned.
export function offlineScorer(
  db: DatabaseSync,
  query: string,
  anchors: readonly { term: string; weight: number }[],
) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim();
  const phrase = normalize(query);
  const terms = memoryTerms(phrase);
  const aliases = new Map<string, Set<string>>();
  for (const row of db
    .prepare(
      "SELECT term,replacement_term AS canonical FROM project_dictionary WHERE action='alias' AND replacement_term IS NOT NULL ORDER BY normalized_term",
    )
    .iterate()) {
    const canonical = normalize(String(row.canonical));
    const name = normalize(String(row.term));
    if (!canonical || !name) continue;
    const group = aliases.get(canonical) ?? new Set([canonical]);
    group.add(name);
    aliases.set(canonical, group);
  }
  const concepts = [...aliases.values()]
    .filter((g) => [...g].some((w) => phrase.includes(w)))
    .slice(0, 16)
    .map((g) => [...g].slice(0, 32));
  const contextual = anchors.filter((a) => a.weight >= 3 && !phrase.includes(a.term));
  return (text: string) => {
    const value = normalize(text);
    const hits = terms.filter((t) => value.includes(t)).length;
    const related = concepts.filter((group) => group.some((word) => value.includes(word))).length;
    const exact = value.includes(phrase);
    const context = contextual.reduce(
      (best, a) => (value.includes(a.term) ? Math.max(best, a.weight) : best),
      0,
    );
    if (!exact && !context && !related && (!hits || hits < Math.ceil(terms.length / 3))) return 0;
    return (exact ? 100 : 0) + context + related * 4 + hits / Math.max(1, terms.length);
  };
}
