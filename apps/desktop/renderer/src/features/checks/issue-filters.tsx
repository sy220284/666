import { issueTypeLabel } from '../../presentation/author-issue-labels.js';
import { authorStatusLabel } from '../../presentation/author-status-labels.js';
export const emptyIssueFilters = { severity: '', kind: '', source: '', text: '' };
export function IssueFilters({
  issueFilters,
  setIssueFilters,
  availableCommentIssueTypes,
}: {
  issueFilters: typeof emptyIssueFilters;
  setIssueFilters: (next: typeof emptyIssueFilters) => void;
  availableCommentIssueTypes: readonly string[];
}) {
  return (
    <div className="filter-bar">
      <label>
        严重程度
        <select
          value={issueFilters?.severity ?? ''}
          onChange={(e) => setIssueFilters({ ...issueFilters, severity: e.currentTarget.value })}
        >
          <option value="">全部程度</option>
          {['high', 'medium', 'low', 'info'].map((v) => (
            <option key={v} value={v}>
              {v === 'info' ? '提示' : authorStatusLabel(v)}
            </option>
          ))}
        </select>
      </label>
      <label>
        问题类别
        <select
          value={issueFilters?.kind ?? ''}
          onChange={(e) => setIssueFilters({ ...issueFilters, kind: e.currentTarget.value })}
        >
          <option value="">全部类别</option>
          {availableCommentIssueTypes.map((v) => (
            <option key={v} value={v}>
              {issueTypeLabel(v)}
            </option>
          ))}
        </select>
      </label>
      <label>
        检查来源
        <select
          value={issueFilters?.source ?? ''}
          onChange={(e) => setIssueFilters({ ...issueFilters, source: e.currentTarget.value })}
        >
          <option value="">全部来源</option>
          <option value="rule">确定性规则</option>
          <option value="ai">智能语义检查</option>
        </select>
      </label>
      <input
        type="search"
        aria-label="查找问题依据"
        placeholder="搜索原因、建议或引文"
        value={issueFilters?.text ?? ''}
        onChange={(e) => setIssueFilters({ ...issueFilters, text: e.currentTarget.value })}
      />
      <button type="button" onClick={() => setIssueFilters(emptyIssueFilters)}>
        清除问题筛选
      </button>
    </div>
  );
}
