import { extractStructuredResult, type TaskResult } from '@agent-pm/core';
import { fmtDateTime } from '../theme.ts';
import { Markdown, renderInline } from './Markdown.tsx';

export function DeliveryCard({
  result,
  submitterName,
  prominent = false,
  checked,
  onToggle,
}: {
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
