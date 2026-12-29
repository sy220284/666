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
