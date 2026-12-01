import { useEffect, useState } from 'react';
import { extractStructuredResult, type TaskResult } from '@agent-pm/core';
import { fmtTime } from '../theme.ts';
import { Markdown, renderInline } from './Markdown.tsx';

export function DeliveryCard({
  taskId,
  result,
  submitterName,
  prominent = false,
}: {
  taskId: string;
  result: TaskResult;
  submitterName?: string;
  /** 待 review 狀態下以置頂強調卡片樣式呈現 */
  prominent?: boolean;
}) {
  const view = extractStructuredResult(result);
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setChecked({});
  }, [taskId, result.submitted_at]);

  const manualTotal = view.manualChecks.length;
  const manualDone = view.manualChecks.filter((_, i) => checked[i]).length;

  return (
    <section className={`delivery-card ${prominent ? 'prominent' : ''}`} aria-label="交付摘要">
      <div className="dc-head">
        <strong>{prominent ? '交付審閱' : '交付內容'}</strong>
        <span className="muted">
          {submitterName ?? result.submitted_by}
          {result.submitted_at ? ` · ${fmtTime(result.submitted_at)}` : ''}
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
            <em className={manualDone === manualTotal ? 'done' : ''}>
              已確認 {manualDone}/{manualTotal}
            </em>
          </div>
          <ul className="dc-checks">
            {view.manualChecks.map((item, i) => (
              <li key={i} className={checked[i] ? 'checked' : ''}>
                <label>
                  <input
                    type="checkbox"
                    checked={!!checked[i]}
                    onChange={() => setChecked((prev) => ({ ...prev, [i]: !prev[i] }))}
                  />
                  <span>{renderInline(item, `mc-${i}`)}</span>
                </label>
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
