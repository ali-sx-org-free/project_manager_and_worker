import assert from 'node:assert/strict';
import test from 'node:test';
import {
  briefResultSummary,
  extractStructuredResult,
  formatResultMarkdown,
  hasResultContent,
  normalizeResultInput,
} from './result.ts';

test('結構化交付規範化與 Markdown 合成：只填結構化欄位也能產出完整 summary', () => {
  const norm = normalizeResultInput({
    tldr: '已將正式伺服器從 v0.12.1 升至 v0.12.2，點批准即可結案。',
    manual_checks: ['重跑既有場景確認正常', '在 Portal 操作資料夾功能'],
    highlights: ['完成更新包雜湊與簽章校驗', '完成原地升級並遷移資料庫至 0023'],
    details: 'SHA256SUMS.txt 通過\nSQLite integrity_check ok',
  });
  assert.equal(hasResultContent(norm), true);
  assert.equal(norm.tldr, '已將正式伺服器從 v0.12.1 升至 v0.12.2，點批准即可結案。');
  assert.deepEqual(norm.manual_checks, ['重跑既有場景確認正常', '在 Portal 操作資料夾功能']);
  assert.deepEqual(norm.highlights, ['完成更新包雜湊與簽章校驗', '完成原地升級並遷移資料庫至 0023']);
  assert.match(norm.summary, /### 結論/);
  assert.match(norm.summary, /### ⚠️ 需要你確認/);
  assert.match(norm.summary, /- \[ \] 重跑既有場景確認正常/);
  assert.match(norm.summary, /<details>\n<summary>技術自檢明細<\/summary>/);

  const view = extractStructuredResult({ ...norm });
  assert.equal(view.structured, true);
  assert.equal(view.tldr, norm.tldr);
  assert.deepEqual(view.manualChecks, norm.manual_checks);
  assert.deepEqual(view.highlights, norm.highlights);
  assert.equal(view.details, norm.details);
  assert.equal(view.body, undefined);
});

test('只填舊版 summary：完全向後兼容，原樣保留', () => {
  const norm = normalizeResultInput({ summary: '完成' });
  assert.equal(norm.summary, '完成');
  assert.equal(formatResultMarkdown(norm), '完成');
  assert.equal(norm.tldr, undefined);
  const view = extractStructuredResult({ ...norm });
  assert.equal(view.structured, false);
  assert.equal(view.body, '完成');
  assert.equal(briefResultSummary(norm), '完成');
});

test('純 Markdown 模板 summary 自動解析為結構化審閱視圖', () => {
  const md = [
    '**結論**：已完成登入頁改版，點批准後會合併 PR。',
    '',
    '### 需要你確認',
    '- 手機版寬度排版',
    '- 錯誤提示文案',
    '',
    '### 主要改動',
    '- 新增表單即時校驗',
    '- 補上載入中狀態',
    '',
    '<details>',
    '<summary>技術自檢明細</summary>',
    'npm test 全過，commit abc1234',
    '</details>',
  ].join('\n');

  const view = extractStructuredResult({ summary: md });
  assert.equal(view.structured, true);
  assert.equal(view.tldr, '已完成登入頁改版，點批准後會合併 PR。');
  assert.deepEqual(view.manualChecks, ['手機版寬度排版', '錯誤提示文案']);
  assert.deepEqual(view.highlights, ['新增表單即時校驗', '補上載入中狀態']);
  assert.equal(view.details, 'npm test 全過，commit abc1234');
});

test('舊版單行長文字磚塊（含 1. / 2. 編號）自動整理為分段可讀格式並保留原文', () => {
  const wall =
    '已從原 5% 檢查點接續，完成本任務全部自動驗收，交付待 PM 審閱。 1. 正式發布與更新包：確認 v0.12.2 已正式發布，雜湊與簽章通過。 2. 升級前：實際版本 v0.12.1，資料庫遷移 0022。 3. 升級後：實際執行 v0.12.2，資料庫遷移為 0023。 依任務明定範圍，既有場景重跑由使用者另行人工驗收。';
  const view = extractStructuredResult({ summary: wall });
  assert.equal(view.structured, false);
  assert.equal(view.raw, wall);
  assert.ok(view.body?.includes('\n\n1. '));
  assert.ok(view.body?.includes('\n\n2. '));
  assert.ok(view.body?.includes('\n\n依任務明定範圍'));
});

test('briefResultSummary 優先取 tldr 並去除 Markdown 雜訊', () => {
  assert.equal(
    briefResultSummary({
      summary: '### 結論\n\n- **這是一條長說明**',
      tldr: '一句話結論',
    }),
    '一句話結論',
  );
  assert.equal(
    briefResultSummary({
      summary: '### 結論\n\n- **完成 API 開發**',
    }),
    '完成 API 開發',
  );
});
