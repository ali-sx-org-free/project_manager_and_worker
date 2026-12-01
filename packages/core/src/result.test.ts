import assert from 'node:assert/strict';
import test from 'node:test';
import {
  briefResultSummary,
  clipResultInput,
  compactResultSummary,
  deliveryWorklogSummary,
  extractStructuredResult,
  formatResultMarkdown,
  freeSummary,
  hasResultContent,
  normalizeResultInput,
  RESULT_LIMITS,
  reviewCommentWithChecks,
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

test('worker 另外寫的 summary 跟 details、highlights 一起給時不會丟：留言、PR 和審閱卡片都看得到', () => {
  const norm = normalizeResultInput({
    tldr: '完成',
    highlights: ['要點 A'],
    details: 'npm test ok',
    summary: '第 3 條驗收標準需要 PM 決定',
  });
  const md = formatResultMarkdown(norm);
  assert.match(md, /### 補充說明\n\n第 3 條驗收標準需要 PM 決定/);
  // 補充說明在明細前面，明細仍然折疊
  assert.ok(md.indexOf('補充說明') < md.indexOf('<details>'));
  assert.equal(extractStructuredResult({ ...norm }).body, '第 3 條驗收標準需要 PM 決定');
  // 交付寫進接力記錄的那一條：結論 + 要點 + 補充說明
  assert.equal(deliveryWorklogSummary(norm), '交付：完成\n- 要點 A\n\n第 3 條驗收標準需要 PM 決定');
});

test('自動拼出來的 summary（含明細的完整版、不含明細的精簡版）不會被當成 worker 寫的再顯示一次', () => {
  const fields = { tldr: '結論', manual_checks: ['確認 X'], highlights: ['要點'], details: '明細' };
  const full = normalizeResultInput(fields);
  const compact = compactResultSummary(full);
  assert.doesNotMatch(compact, /明細/);
  for (const summary of [full.summary, compact, '結論']) {
    const r = { ...fields, summary };
    assert.equal(freeSummary(r), undefined, summary);
    assert.equal(extractStructuredResult(r).body, undefined);
    assert.equal(formatResultMarkdown(r).split('### 結論').length - 1, 1);
  }
  // worker 自己寫了 summary 就原樣存
  assert.equal(compactResultSummary({ ...fields, summary: '我的說明' }), '我的說明');
});

test('超長欄位按上限截斷，並說明截了哪些', () => {
  const { input, truncated } = clipResultInput({
    tldr: '短',
    highlights: Array.from({ length: RESULT_LIMITS.items + 5 }, (_, i) => `要點 ${i}`),
    details: 'x'.repeat(RESULT_LIMITS.details + 100),
  });
  assert.deepEqual(truncated, ['highlights', 'details']);
  assert.equal(input.highlights!.length, RESULT_LIMITS.items);
  assert.ok(input.details!.length <= RESULT_LIMITS.details);
  assert.match(input.details!, /已截斷，原文 20100 字/);
  assert.ok(normalizeResultInput({ details: 'y'.repeat(50000) }).details!.length <= RESULT_LIMITS.details);
});

test('Markdown 模板裡不認識的標題會結束上一段，不會被吞進要點', () => {
  const view = extractStructuredResult({
    summary: ['### 結論', '完成', '', '### 主要成果', '- 做了 A', '', '### 測試結果', '全部通過'].join('\n'),
  });
  assert.deepEqual(view.highlights, ['做了 A']);
  assert.match(view.body ?? '', /### 測試結果\n全部通過/);
});

test('review 意見附上人工確認：批准一律附、退回只附勾過的', () => {
  const items = ['看文案', '試手機版'];
  assert.equal(reviewCommentWithChecks('好', items, (i) => i === 0, 'approve'), '好\n\n人工確認 1/2：\n- [x] 看文案\n- [ ] 試手機版');
  assert.equal(reviewCommentWithChecks('', items, () => false, 'approve'), '人工確認 0/2：\n- [ ] 看文案\n- [ ] 試手機版');
  assert.equal(reviewCommentWithChecks('文案要改', items, () => false, 'reject'), '文案要改');
  assert.match(reviewCommentWithChecks('文案要改', items, (i) => i === 1, 'reject'), /人工確認 1\/2：\n- \[ \] 看文案\n- \[x\] 試手機版/);
  assert.equal(reviewCommentWithChecks('好', [], () => true, 'approve'), '好');
});
