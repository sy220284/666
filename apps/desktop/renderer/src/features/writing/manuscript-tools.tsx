import { useState, type MutableRefObject } from 'react';
import type { Editor } from '@worldforge/editor-core';
import { reviewText, type ReviewLine, type ReviewItem } from './manuscript-review.js';

export function ManuscriptTools({
  editor,
  disabled,
  readOnly,
  close,
}: {
  editor: MutableRefObject<Editor | null>;
  disabled: boolean;
  readOnly: boolean;
  close: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{
    doc: Editor['state']['doc'];
    items: ReviewItem[];
    format: boolean;
  } | null>(null);
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(30);
  const [selection, setSelection] = useState(false);
  function run(mode: Parameters<typeof reviewText>[1]) {
    const instance = editor.current;
    if (!instance || disabled) return;
    const { doc, selection: range } = instance.state;
    if (selection && range.empty) {
      setSnapshot(null);
      setNotice('请先选择正文。');
      return;
    }
    const lines: ReviewLine[] = [];
    doc.forEach((block, pos) => {
      if (!block.isTextblock || block.content.size === 0) {
        // Preserve paragraph boundaries when checking for adjacent duplicates.
        lines.push({ text: '', from: pos, locked: false });
        return;
      }
      const start = pos + 1;
      const from = selection ? Math.max(start, range.from) : start;
      const to = selection
        ? Math.min(start + block.content.size, range.to)
        : start + block.content.size;
      if (to <= from) return;
      lines.push({
        text: block.textBetween(from - start, to - start),
        from,
        locked: block.attrs.locked === true,
        partialStart: from > start,
        partialEnd: to < start + block.content.size,
      });
    });
    const items = reviewText(lines, mode);
    setLimit(30);
    setSnapshot({ doc, items, format: mode !== 'check' });
    const skipped = items.filter((item) => item.locked).length;
    setNotice(
      mode === 'check'
        ? `发现 ${items.length} 处可核对内容`
        : `将调整 ${items.length - skipped} 段，跳过 ${skipped} 段锁定内容`,
    );
  }
  function current() {
    const instance = editor.current;
    if (!snapshot || !instance || instance.state.doc !== snapshot.doc || disabled) {
      setNotice('正文已变化，请重新检查或预览。');
      setSnapshot(null);
      return null;
    }
    return instance;
  }
  function apply() {
    const instance = current();
    if (!instance || readOnly || !snapshot?.format) return;
    const tr = instance.state.tr;
    for (const item of [...snapshot.items].reverse())
      if (!item.locked && item.after !== undefined) tr.insertText(item.after, item.from, item.to);
    if (tr.docChanged) instance.view.dispatch(tr);
    setSnapshot(null);
    setNotice('已完成排版，可撤销。');
  }
  return (
    <section className="manuscript-review" aria-label="当前稿检查与排版">
      <div className="inline-actions">
        <select
          aria-label="检查和排版范围"
          value={selection ? 'selection' : 'chapter'}
          onChange={(event) => {
            setSelection(event.target.value === 'selection');
            setSnapshot(null);
            setNotice('');
          }}
        >
          <option value="chapter">当前章</option>
          <option value="selection">选中文字</option>
        </select>
        {selection && <span>缩进与去空格只调整选区包含的段首或段尾。</span>}
        <button type="button" disabled={disabled} onClick={() => run('check')}>
          检查文字
        </button>
        {(['trim', 'indent', 'width'] as const).map((mode, index) => (
          <button
            key={mode}
            type="button"
            disabled={readOnly || disabled}
            onClick={() => run(mode)}
          >
            {['去除首尾空格', '首行缩进两格', '全角字母数字转半角'][index]}
          </button>
        ))}
        <button type="button" onClick={close}>
          关闭
        </button>
      </div>
      <p role="status">{notice || '本地检查成对符号、相邻重复段落和隐藏字符。排版先预览。'}</p>
      {snapshot?.items.slice(0, limit).map((item, index) => (
        <button
          className="manuscript-item"
          type="button"
          key={index}
          onClick={() => {
            const instance = current();
            if (instance)
              instance
                .chain()
                .setTextSelection({ from: item.from, to: item.to })
                .focus()
                .scrollIntoView()
                .run();
          }}
        >
          {item.locked ? '已锁定 · ' : ''}
          {item.label} · {item.before.slice(0, 90)}
          {item.after !== undefined ? ' → ' + item.after.slice(0, 90) : ''}
        </button>
      ))}
      {snapshot && snapshot.items.length > limit ? (
        <button type="button" onClick={() => setLimit(limit + 30)}>
          显示更多
        </button>
      ) : null}
      {snapshot?.format && snapshot.items.some((item) => !item.locked) ? (
        <button type="button" disabled={disabled || readOnly} onClick={apply}>
          应用全部预览修改
        </button>
      ) : null}
    </section>
  );
}
