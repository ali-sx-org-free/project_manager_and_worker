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

// ───────────────────────── 長度上限 ─────────────────────────

/** 交付各欄位的長度上限。跟檢查點一樣不能無限長：hub 上一次交付是一條 Issue 留言，
 *  GitHub 單條留言最多 65536 字元，超過會整條寫失敗。 */
export const RESULT_LIMITS = {
  tldr: 600,
  /** manual_checks / highlights 每一條 */
  item: 600,
  /** manual_checks / highlights 各自最多幾條 */
  items: 20,
  summary: 8000,
  details: 20000,
} as const;

const clip = (s: string, max: number): string => {
  if (s.length <= max) return s;
  const note = `\n\n…（已截斷，原文 ${s.length} 字）`;
  return s.slice(0, Math.max(0, max - note.length)).trimEnd() + note;
};
const clipLine = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

/** 按 RESULT_LIMITS 截斷，並說明截了哪些欄位（apm 會提示 worker） */
export function clipResultInput(input: TaskResultInput): { input: TaskResultInput; truncated: string[] } {
  const truncated: string[] = [];
  const text = (key: 'summary' | 'tldr' | 'details', max: number, line = false) => {
    const v = cleanStr(input[key]);
    if (v === undefined) return undefined;
    if (v.length > max) truncated.push(key);
    return line ? clipLine(v, max) : clip(v, max);
  };
  const items = (key: 'manual_checks' | 'highlights') => {
    const v = cleanList(input[key]);
    if (!v) return undefined;
    if (v.length > RESULT_LIMITS.items || v.some((x) => x.length > RESULT_LIMITS.item)) truncated.push(key);
    return v.slice(0, RESULT_LIMITS.items).map((x) => clipLine(x, RESULT_LIMITS.item));
  };
  return {
    input: {
      summary: text('summary', RESULT_LIMITS.summary),
      tldr: text('tldr', RESULT_LIMITS.tldr, true),
      manual_checks: items('manual_checks'),
      highlights: items('highlights'),
      details: text('details', RESULT_LIMITS.details),
      pr_url: cleanStr(input.pr_url),
    },
    truncated,
  };
}

// ───────────────────────── 合成給人看的 Markdown ─────────────────────────

type Sections = Pick<TaskResultInput, 'tldr' | 'manual_checks' | 'highlights' | 'details'>;

/** 只用結構化欄位拼出的 Markdown；withDetails=false 時不含技術明細（存進 hub 留言 meta 的精簡版） */
function renderSections(r: Sections, withDetails = true): string {
  const tldr = cleanStr(r.tldr);
  const manualChecks = cleanList(r.manual_checks);
  const highlights = cleanList(r.highlights);
  const details = withDetails ? cleanStr(r.details) : undefined;
  const parts: string[] = [];
  if (tldr) parts.push(`### 結論\n\n${tldr}`);
  if (manualChecks?.length) parts.push(`### ⚠️ 需要你確認\n\n${manualChecks.map((x) => `- [ ] ${x}`).join('\n')}`);
  if (highlights?.length) parts.push(`### 主要成果\n\n${highlights.map((x) => `- ${x}`).join('\n')}`);
  if (details) parts.push(`<details>\n<summary>技術自檢明細</summary>\n\n${details}\n</details>`);
  return parts.join('\n\n');
}

const hasSections = (r: Sections) =>
  !!(cleanStr(r.tldr) || cleanList(r.manual_checks)?.length || cleanList(r.highlights)?.length || cleanStr(r.details));

/** worker 自己寫的 summary。apm／系統自動拼出來的 summary（等於 tldr，或等於結構化欄位拼成的 Markdown）不算，
 *  否則同一段內容會在留言、PR 和審閱卡片裡重複出現 */
export function freeSummary(r: Pick<TaskResultInput, 'summary'> & Sections): string | undefined {
  const s = cleanStr(r.summary);
  if (!s || !hasSections(r)) return s;
  if (s === cleanStr(r.tldr) || s === renderSections(r) || s === renderSections(r, false)) return undefined;
  return s;
}

/** 把結構化欄位格式化為乾淨、適合 GitHub Issue / PR 閱讀的 Markdown。
 *  worker 另外寫的 summary 放在「補充說明」，不會因為填了 details 或 highlights 就被丟掉 */
export function formatResultMarkdown(r: Pick<TaskResultInput, 'summary'> & Sections): string {
  if (!hasSections(r)) return cleanStr(r.summary) ?? '';
  const free = freeSummary(r);
  const head = renderSections(r, false);
  const details = cleanStr(r.details);
  return [
    head,
    free ? `### 補充說明\n\n${free}` : '',
    details ? `<details>\n<summary>技術自檢明細</summary>\n\n${details}\n</details>` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 存進 hub 留言 meta 的 summary：worker 自己寫的就原樣存；只填了結構化欄位時存不含明細的精簡版。
 *  舊版 apm 只認 summary，這樣它也看得到結論和要點；明細另外存在 details，不必存兩份 */
export function compactResultSummary(r: Pick<TaskResultInput, 'summary'> & Sections): string {
  return freeSummary(r) ?? (renderSections(r, false) || cleanStr(r.details) || '');
}

/** 規範化交付輸入：結構化欄位與舊版純 summary 完全兼容，確保總有可讀的 summary；超過 RESULT_LIMITS 的部分截斷 */
export function normalizeResultInput(raw: TaskResultInput): NormalizedResultInput {
  const input = clipResultInput(raw ?? {}).input;
  const { tldr, manual_checks, highlights, details, pr_url } = input;
  const rawSummary = cleanStr(input.summary);
  const hasStructured = hasSections(input);
  const summary = rawSummary ?? (hasStructured ? renderSections({ tldr, manual_checks, highlights, details }) : '');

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

/** 交付寫進接力記錄的那一條：被退回時，接手的人從這裡看「上次做了什麼」，所以除了結論也帶上要點和待確認項 */
export function deliveryWorklogSummary(result: Pick<TaskResult, 'summary' | 'tldr' | 'manual_checks' | 'highlights' | 'details'>): string {
  if (!hasSections(result)) return `交付：${clip(cleanStr(result.summary) ?? '', 4000)}`;
  const lines = [`交付：${briefResultSummary(result, 300)}`];
  for (const h of cleanList(result.highlights) ?? []) lines.push(`- ${clipLine(h, 200)}`);
  const checks = cleanList(result.manual_checks) ?? [];
  if (checks.length) lines.push('', `需要人工確認：${checks.map((x) => clipLine(x, 120)).join('；')}`);
  const free = freeSummary(result);
  if (free) lines.push('', clip(free, 1500));
  return lines.join('\n');
}

/** review 意見後面附上「需要你手動確認」的勾選結果。網頁和 apm review 用同一個格式，hub 上的記錄才一致。
 *  批准時一律附上（沒勾的也列出來，記錄誰批准時哪些沒確認）；退回時只有勾過的才附，告訴 worker 哪些已經沒問題 */
export function reviewCommentWithChecks(
  comment: string,
  manualChecks: string[],
  checked: (index: number) => boolean,
  decision: 'approve' | 'reject',
): string {
  const ticked = manualChecks.filter((_, i) => checked(i)).length;
  if (!manualChecks.length || (decision === 'reject' && !ticked)) return comment.trim();
  const list = manualChecks.map((x, i) => `- [${checked(i) ? 'x' : ' '}] ${x}`).join('\n');
  return [comment.trim(), `人工確認 ${ticked}/${manualChecks.length}：\n${list}`].filter(Boolean).join('\n\n');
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

/** 把舊版擠成一整段的長文字整理成帶換行的可讀 Markdown：
 *  - 「…。 1. …。 2. …」這種編號，每條另起一段
 *  - 中文句號、問號、驚嘆號後面還跟著空白，多半是原本的換行被壓掉了，也另起一段 */
function formatLegacyWall(text: string): string | null {
  if (text.includes('\n') || text.length < 120) return null;
  const formatted = text
    .replace(/([。；;！!？?])\s*(\d+[.)、]\s+)/g, '$1\n\n$2')
    .replace(/([。！？])[ \t\u3000]+(?=\S)/g, '$1\n\n');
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
    // worker 自己另外寫的 summary 一律保留成正文；系統自動拼出來的不重複顯示
    const body = freeSummary(result);
    return {
      structured: true,
      tldr,
      manualChecks,
      highlights,
      details,
      ...(body ? { body } : {}),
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
    if (/^(補充說明|补充说明|說明|说明|備註|备注|notes?)$/i.test(h)) return 'other';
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
      // 不認識的標題（例如「### 測試結果」）結束上一段，連標題一起放進正文，不要被吞進要點或待確認清單
      current = 'other';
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
