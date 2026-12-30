// Extractive evidence only. A matched sentence is never promoted to a confirmed fact.
const signals = [
  /得知|发现|揭开|原来|真相|认出|身份|隐瞒/u,
  /约定|答应|承诺|发誓|切记|秘密|线索/u,
  /交给|获得|夺走|失去|留下|毁掉|藏起/u,
  /死亡|死去|牺牲|复活|重伤|突破|失踪/u,
  /决心|决定|背叛|结盟|拒绝|因此|为了|代价/u,
];

export function storyExcerpt(paragraphs: readonly string[], limit = 2400): string {
  const spans: { block: number; text: string; score: number }[] = [];
  paragraphs.forEach((paragraph, block) => {
    const normalized = paragraph.replace(/\s+/gu, ' ').trim();
    for (const text of normalized.match(/[^。！？!?]{1,160}[。！？!?]*[”」』]?/gu) ?? []) {
      const score = signals.reduce((total, pattern) => total + Number(pattern.test(text)), 0);
      spans.push({ block, text, score });
    }
  });
  const selected = new Set<number>();
  const seen = new Set<string>();
  let remaining = limit;
  function take(index: number) {
    const span = spans[index];
    if (!span || seen.has(span.text)) return;
    const cost = span.text.length + String(span.block + 1).length + 6;
    if (cost > remaining) return;
    selected.add(index);
    seen.add(span.text);
    remaining -= cost;
  }
  take(0);
  take(spans.length - 1);
  // Reserve space across the chapter before spending spare capacity on dense passages.
  const ranked = spans
    .map((_, index) => index)
    .sort((a, b) => spans[b]!.score - spans[a]!.score || a - b);
  const covered = new Set<number>();
  for (const index of ranked) {
    const section = Math.floor((index * 10) / spans.length);
    if (covered.has(section)) continue;
    take(index);
    covered.add(section);
  }
  ranked.forEach(take);
  return [...selected]
    .sort((a, b) => a - b)
    .map((index) => {
      const span = spans[index]!;
      return `[段${span.block + 1}] ${span.text}`;
    })
    .join('\n');
}

// Use bounded query terms only for ranking historical evidence. They never alter prose.
export function memoryTerms(query: string): string[] {
  const terms = new Set<string>();
  const chunks = query.toLowerCase().match(/[\p{Script=Han}]{2,}|[a-z0-9]{3,}/gu) ?? [];
  for (const word of chunks) {
    if (/^[a-z0-9]/u.test(word)) terms.add(word);
    else {
      const letters = Array.from(word);
      for (let i = 1; i < letters.length && terms.size < 24; i++) {
        const term = letters.slice(i - 1, i + 1).join('');
        if (!/[的了是在和与]/u.test(term)) terms.add(term);
      }
    }
    if (terms.size >= 24) break;
  }
  return [...terms];
}

/** Return an actual contiguous span of the finalized paragraph, centered on the densest clue. */
export function relevantStoryExcerpt(
  text: string,
  terms: readonly { readonly term: string; readonly weight: number }[],
  limit = 640,
): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text.trim();
  const lower = text.toLowerCase();
  // Score distinct terms rather than frequency: a repetitive name must not crowd out a rare
  // object clue. Examine bounded occurrences and the final occurrence of each term.
  const anchors = new Set<number>();
  for (const { term } of terms) {
    if (!term) continue;
    let hit = lower.indexOf(term);
    for (let occurrence = 0; hit >= 0 && occurrence < 8; occurrence += 1) {
      anchors.add(hit);
      hit = lower.indexOf(term, hit + term.length);
    }
    const last = lower.lastIndexOf(term);
    if (last >= 0) anchors.add(last);
  }
  if (!anchors.size) {
    for (const signal of signals) {
      const hit = text.search(signal);
      if (hit >= 0) anchors.add(hit);
    }
  }
  let bestStart = 0;
  let bestScore = -1;
  for (const hit of anchors) {
    const start = Math.max(0, Math.min(hit - Math.floor(limit / 3), text.length - limit));
    const window = lower.slice(start, start + limit);
    const score = terms.reduce(
      (sum, item) => sum + (window.includes(item.term) ? item.weight : 0),
      0,
    );
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }
  // Avoid leaving half of a UTF-16 surrogate at an excerpt boundary.
  if (/[\uDC00-\uDFFF]/u.test(text.charAt(bestStart))) bestStart += 1;
  let end = Math.min(bestStart + limit, text.length);
  if (/[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end -= 1;
  return text.slice(bestStart, end).trim();
}
