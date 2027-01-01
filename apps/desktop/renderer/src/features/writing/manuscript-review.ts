export interface ReviewLine {
  text: string;
  from: number;
  locked: boolean;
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
  ]);
  const closing = new Set(pairs.values());
  const stack: { close: string; item: ReviewItem }[] = [];
  let previous = '';
  for (const { text, from, locked } of lines) {
    if (!text.trim()) {
      previous = '';
      continue;
    }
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
      const after =
        format === 'indent'
          ? '　　' + text.trim()
          : format === 'width'
            ? text.replace(/[０-９Ａ-Ｚａ-ｚ]/gu, (char) =>
                String.fromCharCode(char.charCodeAt(0) - 0xfee0),
              )
            : text.trim();
      if (text !== after) add('排版', 0, text.length, after);
      continue;
    }
    if (text.trim() === previous) add('相邻段落重复', 0, text.length);
    previous = text.trim();
    for (const match of text.matchAll(/[\u200b\ufeff\u00ad]|[ \t\u3000]+$/gu))
      add('不可见字符或段尾空格', match.index, match.index + match[0].length);
    for (const match of text.matchAll(/[“”‘’（）【】《》]/gu)) {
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
