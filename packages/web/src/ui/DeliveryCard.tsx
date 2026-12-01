import { useEffect, useState } from 'react';
import { extractStructuredResult, type TaskResult } from '@agent-pm/core';
import { backend } from '../backend.ts';
import { useStore } from '../store.ts';
import { fmtDateTime } from '../theme.ts';
import { Markdown, renderInline } from './Markdown.tsx';

/** 本機管理端 GET /api/tasks/:id/pr 返回的 PR 狀態（跟 @agent-pm/github 的 PrStatus 一樣） */
interface PrStatus {
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  changed_files: number | null;
  additions: number | null;
  deletions: number | null;
  mergeable: boolean | null;
  mergeable_state: string | null;
  checks: { total: number; passed: number; failed: number; pending: number; failing: string[] };
}

/** PR 改了多少、CI 過了沒、能不能合併：審的人不用點進 GitHub 就有個底。只有連本機管理端（hub 模式）時查得到 */
function PrSummary({ taskId, prUrl }: { taskId: string; prUrl: string }) {
  const hub = useStore((s) => s.hub);
  const [pr, setPr] = useState<PrStatus | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = (fresh = false) => {
    setLoading(true);
    setError('');
    backend
      .hubGet(`/api/tasks/${encodeURIComponent(taskId)}/pr${fresh ? '?fresh=1' : ''}`)
      .then((d) => setPr(d as PrStatus | null))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    setPr(null);
    if (hub) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, prUrl, !!hub]);
  if (!hub) return null;
  if (error) return <p className="dc-pr-status muted">PR 狀態讀不到：{error}</p>;
  if (!pr) return <p className="dc-pr-status muted">{loading ? '正在讀 PR 狀態…' : ''}</p>;
  const c = pr.checks;
  const conflict = pr.state === 'open' && (pr.mergeable === false || pr.mergeable_state === 'dirty');
  return (
    <div className="dc-pr-status">
      {pr.state !== 'open' && <span className="chip">{pr.state === 'merged' ? '已合併' : '已關閉'}</span>}
      {pr.draft && <span className="chip">草稿</span>}
      {pr.changed_files !== null && (
        <span className="chip" title="改動的檔案數和行數">
          {pr.changed_files} 個檔案 <b className="add">+{pr.additions ?? 0}</b> <b className="del">−{pr.deletions ?? 0}</b>
        </span>
      )}
      <span
        className={`chip ${c.failed ? 'bad' : c.pending ? 'wait' : c.total ? 'ok' : ''}`}
        title={c.failing.length ? `失敗的檢查：${c.failing.join('、')}` : undefined}
      >
        {!c.total
          ? '沒有 CI 檢查'
          : c.failed
            ? `✗ ${c.failed} 項檢查失敗`
            : c.pending
              ? `… 檢查進行中 ${c.passed}/${c.total}`
              : `✓ ${c.total} 項檢查通過`}
      </span>
      {conflict && <span className="chip bad">有衝突，合併不了</span>}
      {pr.state === 'open' && !conflict && pr.mergeable_state === 'behind' && <span className="chip wait">落後於目標分支</span>}
      <button className="link" disabled={loading} onClick={() => load(true)} title="重新讀取 PR 狀態">
        {loading ? '讀取中…' : '刷新'}
      </button>
    </div>
  );
}

export function DeliveryCard({
  taskId,
  result,
  submitterName,
  prominent = false,
  checked,
  onToggle,
}: {
  taskId: string;
  result: TaskResult;
  submitterName?: string;
  /** 待 review 狀態下以置頂強調卡片樣式呈現 */
  prominent?: boolean;
  /** 「需要你手動確認」各項有沒有勾。由側欄管理，批准時會把勾選結果寫進 review 意見 */
  checked?: Record<number, boolean>;
  /** 給了才能勾選；已經 review 過的交付只顯示清單 */
  onToggle?: (index: number) => void;
}) {
  const view = extractStructuredResult(result);
  const interactive = !!onToggle;
  const manualTotal = view.manualChecks.length;
  const manualDone = view.manualChecks.filter((_, i) => checked?.[i]).length;

  return (
    <section className={`delivery-card ${prominent ? 'prominent' : ''}`} aria-label="交付摘要">
      <div className="dc-head">
        <strong>{prominent ? '交付審閱' : '交付內容'}</strong>
        <span className="muted" title={result.submitted_at ? new Date(result.submitted_at).toLocaleString('zh-Hant') : undefined}>
          {submitterName ?? result.submitted_by}
          {result.submitted_at ? ` · ${fmtDateTime(result.submitted_at)}` : ''}
        </span>
      </div>

      {view.tldr && (
        <div className="dc-tldr">
          <span className="dc-label">結論</span>
          <Markdown text={view.tldr} />
        </div>
      )}

      {manualTotal > 0 && (
        <div className="dc-manual" role="region" aria-label="需要你手動確認">
          <div className="dc-manual-head">
            <span>⚠️ 需要你手動確認</span>
            {interactive && (
              <em className={manualDone === manualTotal ? 'done' : ''}>
                已確認 {manualDone}/{manualTotal}
              </em>
            )}
          </div>
          <ul className="dc-checks">
            {view.manualChecks.map((item, i) => (
              <li key={i} className={checked?.[i] ? 'checked' : ''}>
                {interactive ? (
                  <label>
                    <input type="checkbox" checked={!!checked?.[i]} onChange={() => onToggle(i)} />
                    <span>{renderInline(item, `mc-${i}`)}</span>
                  </label>
                ) : (
                  <span>{renderInline(item, `mc-${i}`)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {view.highlights.length > 0 && (
        <div className="dc-section">
          <span className="dc-label">主要成果</span>
          <ul className="dc-highlights">
            {view.highlights.map((item, i) => (
              <li key={i}>
                <i aria-hidden="true">✓</i>
                <span>{renderInline(item, `hi-${i}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {view.body && (
        <div className="dc-body">
          {view.structured && <span className="dc-label">補充說明</span>}
          <Markdown text={view.body} />
        </div>
      )}

      {result.pr_url && (
        <div className="dc-pr">
          <a href={result.pr_url} target="_blank" rel="noreferrer">
            打開 PR：{result.pr_url.replace(/^https?:\/\/github\.com\//, '')}
          </a>
          {prominent && <PrSummary taskId={taskId} prUrl={result.pr_url} />}
        </div>
      )}

      {view.details && (
        <details className="dc-details">
          <summary>查看技術自檢明細</summary>
          <div className="dc-details-body">
            <Markdown text={view.details} />
          </div>
        </details>
      )}

      {view.raw && (
        <details className="dc-details dc-raw">
          <summary>查看原始純文字</summary>
          <pre className="dc-raw-pre">{view.raw}</pre>
        </details>
      )}
    </section>
  );
}
