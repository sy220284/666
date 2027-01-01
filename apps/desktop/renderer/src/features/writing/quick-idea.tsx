import { useState } from 'react';
import { runIdeaCapsuleOperation } from '../../bridge/idea-capsule-client.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';

export function QuickIdea({
  projectId,
  chapterId,
  title,
}: {
  projectId: string;
  chapterId: string;
  title: string;
}) {
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const guard = useUnsavedChangesGuard('灵感速记');
  const save = async () => {
    const content = text.trim();
    if (!content || pending) return;
    setPending(true);
    try {
      const result = await runIdeaCapsuleOperation({
        operation: 'idea.create',
        input: {
          projectId,
          ideaKind: 'custom',
          title: Array.from(content.split('\n')[0] ?? content)
            .slice(0, 36)
            .join(''),
          summary: content,
          content,
          divergenceLevel: 'safe',
          depthLevel: 'spark',
          sourceContext: { scopeType: 'chapter', scopeId: chapterId, chapterId, label: title },
        },
      });
      if (result.state !== 'success') {
        setStatus('未能保存，请重试。');
        return;
      }
      guard.clearDirty();
      setText('');
      setStatus('已存入灵感胶囊，正文未改动。');
    } catch {
      setStatus('未能保存，请重试。');
    } finally {
      setPending(false);
    }
  };
  return (
    <details data-quick-idea>
      <summary>灵感速记</summary>
      <textarea
        aria-label="本章灵感"
        placeholder="记录一个线索或人物想法"
        rows={3}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          void save();
        }}
        maxLength={8000}
        disabled={pending}
        value={text}
        onChange={(event) => {
          const value = event.currentTarget.value;
          setText(value);
          setStatus('');
          if (value.trim()) guard.markDirty();
          else guard.clearDirty();
        }}
      />
      <button type="button" disabled={pending || !text.trim()} onClick={() => void save()}>
        保存到灵感胶囊
      </button>
      <p role="status">{status}</p>
    </details>
  );
}
