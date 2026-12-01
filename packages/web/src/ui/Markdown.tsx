import { Fragment, type ReactNode } from 'react';

const SAFE_URL = /^https?:\/\/[^\s<>()]+$/i;
/** `<details>`、`<details open>`，或者 `<details><summary>標題</summary>` 寫在同一行 */
const DETAILS_OPEN = /^<details(?:\s[^>]*)?>(?:\s*<summary>([\s\S]*?)<\/summary>)?$/i;

/** 輕量級行內 Markdown 解析：反引號、加粗、斜體、鏈接（只放行 http/https，純 React 節點零 XSS） */
export function renderInline(text: string, keyPrefix = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  // 依優先級匹配：`code` | [label](url) | **bold** | *italic* | bare https://...
  const re = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|(https?:\/\/[^\s<>"')\]，。；！？、]+)/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${keyPrefix}-${idx++}`;
    if (m[1] !== undefined) {
      out.push(<code key={k}>{m[1]}</code>);
    } else if (m[2] !== undefined && m[3] !== undefined && SAFE_URL.test(m[3])) {
      out.push(
        <a key={k} href={m[3]} target="_blank" rel="noreferrer">
          {m[2]}
        </a>,
      );
    } else if (m[4] !== undefined) {
      out.push(<strong key={k}>{renderInline(m[4], `${k}b`)}</strong>);
    } else if (m[5] !== undefined) {
      out.push(<em key={k}>{m[5]}</em>);
    } else if (m[6] !== undefined && SAFE_URL.test(m[6])) {
      out.push(
        <a key={k} href={m[6]} target="_blank" rel="noreferrer">
          {m[6].replace(/^https?:\/\/github\.com\//, '')}
        </a>,
      );
    } else {
      out.push(m[0]);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderLinesWithBreaks(lines: string[], keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) out.push(<br key={`${keyPrefix}-br-${i}`} />);
    out.push(<Fragment key={`${keyPrefix}-l-${i}`}>{renderInline(line, `${keyPrefix}-${i}`)}</Fragment>);
  });
  return out;
}

function parseBlocks(src: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let b = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // <details> 折疊區塊（可以巢狀；<summary> 可以跟 <details> 寫在同一行）
    const open = trimmed.match(DETAILS_OPEN);
    if (open) {
      let summary = open[1]?.trim() || '查看明細';
      const inner: string[] = [];
      let depth = 1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const t = lines[j].trim();
        if (DETAILS_OPEN.test(t)) depth++;
        else if (/^<\/details>$/i.test(t) && --depth === 0) break;
        const sm = depth === 1 && !open[1] && inner.every((l) => !l.trim()) ? t.match(/^<summary>([\s\S]*?)<\/summary>$/i) : null;
        if (sm) summary = sm[1].trim() || summary;
        else inner.push(lines[j]);
      }
      if (j < lines.length) {
        const k = `${keyPrefix}-det-${b++}`;
        nodes.push(
          <details key={k} className="md-details">
            <summary>{renderInline(summary, `${k}-s`)}</summary>
            <div className="md-details-body">{parseBlocks(inner.join('\n'), `${k}-b`)}</div>
          </details>,
        );
        i = j + 1;
        continue;
      }
      // 沒有對應的 </details>（例如被截斷）：這一行當普通文字顯示，往下走。不能停在原地，否則會死循環
      nodes.push(
        <p key={`${keyPrefix}-p-${b++}`} className="md-p">
          {trimmed}
        </p>,
      );
      i++;
      continue;
    }

    // 圍欄代碼塊 ```
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      nodes.push(
        <pre key={`${keyPrefix}-pre-${b++}`} className="md-pre">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // 分隔線
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push(<hr key={`${keyPrefix}-hr-${b++}`} className="md-hr" />);
      i++;
      continue;
    }

    // 標題 # .. ####
    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const level = hm[1].length;
      const k = `${keyPrefix}-h-${b++}`;
      const content = renderInline(hm[2], k);
      if (level <= 2) nodes.push(<h4 key={k} className="md-h md-h2">{content}</h4>);
      else nodes.push(<h5 key={k} className="md-h md-h3">{content}</h5>);
      i++;
      continue;
    }

    // 引用塊 >
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const k = `${keyPrefix}-q-${b++}`;
      nodes.push(
        <blockquote key={k} className="md-quote">
          {parseBlocks(qLines.join('\n'), k)}
        </blockquote>,
      );
      continue;
    }

    // 無序列表 / 任務清單
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: { checked?: boolean; text: string }[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*[-*•]\s+/, '');
        const cm = raw.match(/^\[([ xX])\]\s+(.*)$/);
        if (cm) items.push({ checked: cm[1].toLowerCase() === 'x', text: cm[2] });
        else items.push({ text: raw });
        i++;
      }
      const k = `${keyPrefix}-ul-${b++}`;
      nodes.push(
        <ul key={k} className="md-ul">
          {items.map((it, idx) => (
            <li key={idx} className={it.checked !== undefined ? 'md-check' : undefined}>
              {it.checked !== undefined && (
                <span className={`md-box ${it.checked ? 'on' : ''}`} aria-hidden="true">
                  {it.checked ? '✓' : ''}
                </span>
              )}
              <span>{renderInline(it.text, `${k}-${idx}`)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // 有序列表
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      const k = `${keyPrefix}-ol-${b++}`;
      nodes.push(
        <ol key={k} className="md-ol">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, `${k}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 普通段落（保留段內換行）
    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        DETAILS_OPEN.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(cur)
      ) {
        break;
      }
      pLines.push(lines[i].trimEnd());
      i++;
    }
    if (!pLines.length) {
      // 保險：任何一輪都至少吃掉一行，否則整個頁面會卡死
      pLines.push(lines[i].trimEnd());
      i++;
    }
    const k = `${keyPrefix}-p-${b++}`;
    nodes.push(
      <p key={k} className="md-p">
        {renderLinesWithBreaks(pLines, k)}
      </p>,
    );
  }

  return nodes;
}

export function Markdown({ text, className }: { text: string | null | undefined; className?: string }) {
  if (!text || !text.trim()) return null;
  return <div className={`md ${className ?? ''}`.trim()}>{parseBlocks(text, 'md')}</div>;
}
