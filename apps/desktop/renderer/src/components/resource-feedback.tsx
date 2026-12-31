import type { BridgeResource } from '../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../presentation/author-error-message.js';

export function ResourceFeedback<T>({
  resource,
  label,
}: {
  readonly resource: BridgeResource<T>;
  readonly label: string;
}) {
  if (resource.state === 'loading') return <p role="status">正在读取{label}…</p>;
  if (resource.state === 'success') return null;
  return (
    <div className="safety-inline is-error" role="alert">
      <span>{resource.error ? authorErrorSummary(resource.error) : `${label}读取已取消。`}</span>
      <button type="button" onClick={() => void resource.refresh()}>
        重试
      </button>
    </div>
  );
}
