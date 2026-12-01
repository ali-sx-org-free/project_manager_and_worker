import type { TaskResult, TaskResultInput } from './types.ts';

export interface NormalizedResultInput {
  summary: string;
  tldr?: string;
  manual_checks?: string[];
  highlights?: string[];
  details?: string;
  pr_url?: string;
}

export interface StructuredDeliveryView {
  /** 是否命中了結構化欄位或結構化 Markdown 段落 */
  structured: boolean;
  tldr?: string;
  manualChecks: string[];
  highlights: string[];
  details?: string;
  /** 除結構化區塊外的剩餘正文（純自由文本或舊版交付） */
  body?: string;
  /** 舊版單行長段落自動拆行後的原文備份 */
  raw?: string;
}

const cleanStr = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\r\n/g, '\n').trim();
  return s ? s : undefined;
};

const cleanList = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const items = v
    .map((x) => (typeof x === 'string' ? x.replace(/\r\n/g, '\n').trim() : ''))
    .filter(Boolean);
  return items.length ? items : undefined;
};

/** 把結構化欄位格式化為乾淨、適合 GitHub Issue / PR 閱讀的 Markdown */
export function formatResultMarkdown(r: Pick<TaskResultInput, 'summary' | 'tldr' | 'manual_checks' | 'highlights' | 'details'>): string {
  const tldr = cleanStr(r.tldr);
  const manualChecks = cleanList(r.manual_checks);
  const highlights = cleanList(r.highlights);
  const details = cleanStr(r.details);
  const summary = cleanStr(r.summary);

  const hasStructured = !!(tldr || manualChecks?.length || highlights?.length || details);
  if (!hasStructured) return summary ?? '';

  const parts: string[] = [];
  if (tldr) parts.push(`### 結論\n\n${tldr}`);
  if (manualChecks?.length) {
    parts.push(`### ⚠️ 需要你確認\n\n${manualChecks.map((x) => `- [ ] ${x}`).join('\n')}`);
  }
  if (highlights?.length) {
    parts.push(`### 主要成果\n\n${highlights.map((x) => `- ${x}`).join('\n')}`);
  }
  if (summary && summary !== tldr && !details) {
    parts.push(summary);
  }
  if (details) {
    parts.push(`<details>\n<summary>技術自檢明細</summary>\n\n${details}\n</details>`);
  }
  return parts.join('\n\n');
}

/** 規範化交付輸入：結構化欄位與舊版純 summary 完全兼容，確保總有可讀的 summary */
export function normalizeResultInput(input: TaskResultInput): NormalizedResultInput {
  const tldr = cleanStr(input.tldr);
  const manual_checks = cleanList(input.manual_checks);
  const highlights = cleanList(input.highlights);
  const details = cleanStr(input.details);
  const pr_url = cleanStr(input.pr_url);
  const rawSummary = cleanStr(input.summary);

  const hasStructured = !!(tldr || manual_checks?.length || highlights?.length || details);
  const summary = rawSummary ?? (hasStructured ? formatResultMarkdown({ tldr, manual_checks, highlights, details }) : '');

  return {
    summary,
    ...(tldr ? { tldr } : {}),
    ...(manual_checks ? { manual_checks } : {}),
    ...(highlights ? { highlights } : {}),
    ...(details ? { details } : {}),
    ...(pr_url ? { pr_url } : {}),
  };
}

/** 判斷一次交付是否包含任何實質內容 */
export function hasResultContent(input: TaskResultInput): boolean {
  const n = normalizeResultInput(input);
  return Boolean(n.summary || n.tldr || n.manual_checks?.length || n.highlights?.length || n.details);
}

/** 取一句話短摘要（給列表、接力記錄、通知使用） */
export function briefResultSummary(result: Pick<TaskResult, 'summary' | 'tldr' | 'highlights'>, maxLen = 140): string {
  const base =
    cleanStr(result.tldr) ??
    result.highlights?.find((x) => x.trim())?.trim() ??
    cleanStr(result.summary)?.split('\n').find((l) => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('<details'))?.trim() ??
    cleanStr(result.summary) ??
    '';
  const flat = base.replace(/^[-*•]\s*(\[[ xX]\]\s*)?/, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
}

const NONE_RE = /^(無|无|沒有|没有|none|n\/a|-|—|無需人工確認|无需人工确认)$/i;

function parseBulletItems(block: string): string[] {
  const lines = block
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const items: string[] = [];
  for (const l of lines) {
    const cleaned = l.replace(/^(?:[-*•]|\d+[.)、])\s*(?:\[[ xX]\]\s*)?/, '').trim();
    if (!cleaned || NONE_RE.test(cleaned)) continue;
    items.push(cleaned);
  }
  return items;
}

/** 把舊版擠成一整段的「...。 1. ...。 2. ...」自動整理成帶換行的可讀 Markdown */
function formatLegacyWall(text: string): string | null {
  if (text.includes('\n') || text.length < 120) return null;
  // 必須至少包含連續的 1. 和 2. 編號段落（出現在句末標點或空白之後）
  if (!/(?:^|[。；;.!！?\s])1\.\s+/.test(text) || !/[。；;.!！?\s]2\.\s+/.test(text)) return null;
  const formatted = text
    .replace(/([。；;！!？?])\s*(\d+\.\s+)/g, '$1\n\n$2')
    .replace(/\s+(依任務|依任务|純維運|纯运维|本摘要|完整診斷|完整诊断)/g, '\n\n$1');
  return formatted !== text ? formatted : null;
}

/** 給前端審閱卡片使用：優先讀取結構化欄位；若只有 Markdown summary 則自動解析段落與 <details>；若為舊版單行磚塊則自動拆段 */
export function extractStructuredResult(result: Pick<TaskResult, 'summary' | 'tldr' | 'manual_checks' | 'highlights' | 'details'>): StructuredDeliveryView {
  const tldr = cleanStr(result.tldr);
  const manualChecks = cleanList(result.manual_checks) ?? [];
  const highlights = cleanList(result.highlights) ?? [];
  const details = cleanStr(result.details);
  const summary = cleanStr(result.summary) ?? '';

  if (tldr || manualChecks.length || highlights.length || details) {
    // 只有當 summary 不是系統自動拼出來的時候，或者用戶額外填了正文且沒填 tldr/highlights 時，才保留 body
    const autoRendered = formatResultMarkdown({ tldr, manual_checks: manualChecks, highlights, details });
    const showBody = Boolean(summary && summary !== autoRendered && summary !== tldr && !highlights.length && !details);
    return {
      structured: true,
      tldr,
      manualChecks,
      highlights,
      details,
      ...(showBody ? { body: summary } : {}),
    };
  }

  if (!summary) return { structured: false, manualChecks: [], highlights: [] };

  // 嘗試從 Markdown 結構化模板解析（支援只用 --summary-file 寫模板的 Worker）
  let work = summary;
  const detailBlocks: string[] = [];
  work = work
    .replace(/<details>\s*(?:<summary>[\s\S]*?<\/summary>)?\s*([\s\S]*?)<\/details>/gi, (_m, inner: string) => {
      const cleaned = inner.trim();
      if (cleaned) detailBlocks.push(cleaned);
      return '';
    })
    .trim();

  type SectionKind = 'tldr' | 'manual' | 'highlights' | 'details' | 'other';
  const classifyHeading = (raw: string): SectionKind | null => {
    const h = raw.replace(/^[#*\s⚠️⚠✅✓]+|[：:*\s]+$/g, '').trim();
    if (/^(結論|结论|總結|总结|tl;?dr|一句話結論|一句话结论)$/i.test(h)) return 'tldr';
    if (/^(需要你確認|需要你确认|需要確認|需要确认|需要人工確認|需要人工确认|人工驗收|人工验收|注意事項|注意事项|風險提示|风险提示|manual[\s_-]?checks?)$/i.test(h))
      return 'manual';
    if (/^(主要成果|主要改動|主要改动|核心改動|核心改动|核心成果|完成項|完成项|做了什麼|做了什么|highlights?)$/i.test(h)) return 'highlights';
    if (/^(技術自檢明細|技术自检明细|技術明細|技术明细|技術細節|技术细节|驗收明細|验收明细|詳細記錄|详细记录|details?)$/i.test(h)) return 'details';
    return null;
  };

  let parsedTldr: string | undefined;
  const parsedManual: string[] = [];
  const parsedHighlights: string[] = [];
  const parsedDetails: string[] = [...detailBlocks];
  const leftovers: string[] = [];

  let current: SectionKind = 'other';
  const buf: Record<SectionKind, string[]> = { tldr: [], manual: [], highlights: [], details: [], other: [] };

  const lines = work.split('\n');
  let matchedSections = detailBlocks.length > 0;

  for (const line of lines) {
    const headingMatch = line.match(/^\s*#{1,4}\s+(.+?)\s*$/);
    if (headingMatch) {
      const kind = classifyHeading(headingMatch[1]);
      if (kind) {
        current = kind;
        matchedSections = true;
        continue;
      }
    }
    const boldLabelMatch = line.match(/^\s*\*\*(.+?)\*\*\s*[：:]\s*(.*)$/);
    if (boldLabelMatch) {
      const kind = classifyHeading(boldLabelMatch[1]);
      if (kind) {
        current = kind;
        matchedSections = true;
        if (boldLabelMatch[2].trim()) buf[current].push(boldLabelMatch[2].trim());
        continue;
      }
    }
    buf[current].push(line);
  }

  if (matchedSections) {
    const tldrText = buf.tldr.join('\n').trim();
    if (tldrText) parsedTldr = tldrText;
    const manualText = buf.manual.join('\n').trim();
    if (manualText) parsedManual.push(...parseBulletItems(manualText));
    const hiText = buf.highlights.join('\n').trim();
    if (hiText) parsedHighlights.push(...parseBulletItems(hiText));
    const detText = buf.details.join('\n').trim();
    if (detText) parsedDetails.unshift(detText);
    const otherText = buf.other.join('\n').trim();
    if (otherText) leftovers.push(otherText);

    return {
      structured: Boolean(parsedTldr || parsedManual.length || parsedHighlights.length || parsedDetails.length),
      tldr: parsedTldr,
      manualChecks: parsedManual,
      highlights: parsedHighlights,
      details: parsedDetails.length ? parsedDetails.join('\n\n') : undefined,
      body: leftovers.length ? leftovers.join('\n\n') : undefined,
    };
  }

  // 純舊版文字：如果是單行磚塊且帶有「1. ... 2. ...」，自動整理出段落呼吸感
  const wallFormatted = formatLegacyWall(summary);
  if (wallFormatted) {
    return {
      structured: false,
      manualChecks: [],
      highlights: [],
      body: wallFormatted,
      raw: summary,
    };
  }

  return {
    structured: false,
    manualChecks: [],
    highlights: [],
    body: summary,
  };
}
