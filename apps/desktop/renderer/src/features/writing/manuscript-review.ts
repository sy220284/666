export interface ReviewLine {
  text: string;
  from: number;
  locked: boolean;
  partialStart?: boolean;
  partialEnd?: boolean;
}
export interface ReviewItem {
  label: string;
  from: number;
  to: number;
  before: string;
  after?: string;
  locked: boolean;
}
export function reviewText(
  lines: readonly ReviewLine[],
  format: 'check' | 'trim' | 'indent' | 'width' = 'check',
) {
  const items: ReviewItem[] = [];
  const pairs = new Map([
    ['“', '”'],
    ['‘', '’'],
    ['（', '）'],
    ['【', '】'],
    ['《', '》'],
    ['「', '」'],
    ['『', '』'],
    ['〈', '〉'],
    ['〔', '〕'],
    ['(', ')'],
    ['[', ']'],
  ]);
  const closing = new Set(pairs.values());
  const stack: { close: string; item: ReviewItem }[] = [];
  let previous = '';
  for (const { text, from, locked, partialStart, partialEnd } of lines) {
    const trimmed = text.trim();
    const add = (label: string, start: number, end: number, after?: string) => {
      const item = {
        label,
        from: from + start,
        to: from + end,
        before: text.slice(start, end),
        locked,
        ...(after !== undefined ? { after } : {}),
      };
      items.push(item);
    };
    if (format !== 'check') {
      if (!trimmed) continue;
      const left = partialStart ? text : text.trimStart();
      const edges = partialEnd ? left : left.trimEnd();
      const after =
        format === 'indent'
          ? (partialStart ? '' : '　　') + edges
          : format === 'width'
            ? text.replace(/[０-９Ａ-Ｚａ-ｚ]/gu, (char) =>
                String.fromCharCode(char.charCodeAt(0) - 0xfee0),
              )
            : edges;
      if (text !== after) add('排版', 0, text.length, after);
      continue;
    }
    if (!partialStart && !partialEnd && trimmed && trimmed === previous)
      add('相邻段落重复', 0, text.length);
    previous = partialStart || partialEnd ? '' : trimmed;
    for (const match of text.matchAll(/[\u200b\ufeff\u00ad]|[ \t\u3000]+$/gu))
      if (!partialEnd || /[\u200b\ufeff\u00ad]/u.test(match[0]))
        add('不可见字符或段尾空格', match.index, match.index + match[0].length);
    for (const match of text.matchAll(/[“”‘’（）【】《》「」『』〈〉〔〕()[\]]/gu)) {
      const char = match[0];
      const close = pairs.get(char);
      if (close)
        stack.push({
          close,
          item: {
            label: '缺少' + close,
            from: from + match.index,
            to: from + match.index + 1,
            before: char,
            locked,
          },
        });
      else if (closing.has(char)) {
        if (stack.at(-1)?.close === char) stack.pop();
        else add('未找到对应的前半符号', match.index, match.index + 1);
      }
    }
  }
  items.push(...stack.map((entry) => entry.item));
  return items.sort((a, b) => a.from - b.from);
}
