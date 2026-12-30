import { useRef, useState, type FormEvent } from 'react';
import type { IdeaKind } from '@worldforge/contracts';
import { runIdeaCapsuleOperation } from '../../bridge/idea-capsule-client.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';

export function IdeaQuickCapture({
  projectId,
  readOnly,
  kinds,
  onSaved,
}: {
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly kinds: readonly (readonly [IdeaKind, string])[];
  readonly onSaved: () => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [kind, setKind] = useState<IdeaKind>('plot');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const saving = useRef(false);
  const unsaved = useUnsavedChangesGuard('手写灵感');
  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (readOnly || saving.current || !title.trim() || !content.trim()) return;
    saving.current = true;
    setPending(true);
    setNotice('正在保存…');
    try {
      const text = content.trim();
      const outcome = await runIdeaCapsuleOperation(
        {
          operation: 'idea.create',
          input: {
            projectId,
            ideaKind: kind,
            title: title.trim(),
            summary: text.slice(0, 8_000),
            content: text,
            divergenceLevel: 'safe',
            depthLevel: 'spark',
            sourceContext: { scopeType: 'project', scopeId: projectId, chapterId: null },
          },
        },
        { mode: 'reject' },
      );
      if (outcome.state !== 'success') {
        setNotice(
          outcome.state === 'failure'
            ? `保存失败 · ${authorErrorSummary(outcome.error)}`
            : '保存未完成，文字已保留。',
        );
        return;
      }
      setTitle('');
      setContent('');
      unsaved.clearDirty();
      setNotice('灵感已保存。');
      try {
        await onSaved();
      } catch {
        setNotice('灵感已保存，请刷新列表查看。');
      }
    } catch {
      setNotice('保存未完成，文字已保留，请重试。');
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  return (
    <section className="feature-card idea-quick-capture" aria-label="记下灵感">
      <h2>记下灵感</h2>
      <p>先记下来，不需要智能连接。</p>
      <form
        className="stacked-form"
        data-unsaved={unsaved.dirty ? 'true' : 'false'}
        onSubmit={(event) => void save(event)}
      >
        <label>
          标题
          <input
            name="title"
            value={title}
            maxLength={512}
            required
            disabled={readOnly || pending}
            onChange={(event) => {
              setTitle(event.target.value);
              unsaved.markDirty();
            }}
          />
        </label>
        <label>
          类型
          <select
            name="ideaKind"
            value={kind}
            disabled={readOnly || pending}
            onChange={(event) => {
              const choice = kinds.find(([value]) => value === event.target.value);
              if (choice) {
                setKind(choice[0]);
                unsaved.markDirty();
              }
            }}
          >
            {kinds.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          内容
          <textarea
            name="content"
            value={content}
            maxLength={200_000}
            required
            disabled={readOnly || pending}
            placeholder="一句对白、一个画面，或突然冒出来的情节。"
            onChange={(event) => {
              setContent(event.target.value);
              unsaved.markDirty();
            }}
          />
        </label>
        <button
          className="primary-button"
          type="submit"
          disabled={readOnly || pending || !title.trim() || !content.trim()}
        >
          {pending ? '正在保存…' : '保存灵感'}
        </button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
    </section>
  );
}
