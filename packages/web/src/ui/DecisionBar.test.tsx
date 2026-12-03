/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Task } from '@agent-pm/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { currentDecision, DecisionBar, outcomeLines, type JustDone } from './DecisionBar.tsx';

const task = (state: Task['state'], extra: Partial<Task> = {}): Task =>
  ({ id: '12', state, title: '升級正式伺服器', reviews: [], result: null, ...extra }) as unknown as Task;
const approved = { reviewer: 'nmgsuyu', decision: 'approve' as const, comment: '', at: Date.UTC(2026, 11, 3, 6, 36) };
const rejected = { reviewer: 'nmgsuyu', decision: 'reject' as const, comment: '少了截圖', at: Date.UTC(2026, 11, 3, 6, 40) };
const just = (extra: Partial<JustDone>): JustDone => ({
  taskId: '12',
  action: 'approve',
  fromState: 'in_review',
  synced: false,
  reviewer: '你',
  at: Date.UTC(2026, 11, 3, 6, 36),
  ...extra,
});
const bar = (t: Task, j: JustDone | null = null) =>
  renderToStaticMarkup(<DecisionBar task={t} just={j} titleOf={(id) => ({ 13: '前端登入頁' })[id]} />);

test('只有任務現在的狀態是最後一次 review 造成的，才算「已批准 / 已退回」', () => {
  assert.equal(currentDecision(task('done', { reviews: [approved] }))?.decision, 'approve');
  assert.equal(currentDecision(task('changes_requested', { reviews: [rejected] }))?.decision, 'reject');
  // 退回後 worker 又交付了：舊的退回不再算數
  assert.equal(currentDecision(task('in_review', { reviews: [rejected] })), null);
  assert.equal(currentDecision(task('done')), null);
});

test('批准的連帶結果：PR 合併、解鎖下游（找得到就用標題）、項目交付', () => {
  const titleOf = (id: string) => ({ 13: '前端登入頁' })[id];
  assert.deepEqual(outcomeLines({ merged: true, unlocked: [13, 14], delivered: true }, titleOf), [
    'PR 已合併',
    '解鎖了下游任務：前端登入頁、#14',
    '項目裡的任務全部完成，已經交付',
  ]);
  assert.deepEqual(outcomeLines({ merged: false, pr_url: 'https://github.com/o/r/pull/3', unlocked: [] }, titleOf), [
    'PR 沒有自動合併，需要的話到 GitHub 上處理',
  ]);
  assert.deepEqual(outcomeLines({ merged: false, pr_url: null }, titleOf), []);
  assert.deepEqual(outcomeLines(undefined, titleOf), []);
});

test('結果條：從任務的 review 記錄算出來，重新整理頁面也還在', () => {
  const out = bar(task('done', { reviews: [approved] }));
  assert.match(out, /class="decision-bar ok"/);
  assert.match(out, /✓ 已批准/);
  assert.match(out, /nmgsuyu/);
  assert.doesNotMatch(out, /<ul>/);
  assert.match(bar(task('changes_requested', { reviews: [rejected] })), /↩ 已退回/);
  assert.equal(bar(task('in_review')), '');
});

test('結果條：剛按下批准，畫面還沒同步到 done 就先顯示，並帶上 PR 合併和解鎖的結果', () => {
  const j = just({ outcome: { merged: true, unlocked: [13] } });
  const before = bar(task('in_review'), j);
  assert.match(before, /✓ 已批准/);
  assert.match(before, /你/);
  assert.match(before, /<li>PR 已合併<\/li><li>解鎖了下游任務：前端登入頁<\/li>/);
  // 同步到 done 之後：用 hub 上記下的 reviewer，連帶結果還在
  const after = bar(task('done', { reviews: [approved] }), { ...j, synced: true });
  assert.match(after, /nmgsuyu/);
  assert.match(after, /PR 已合併/);
  // 別的任務上的動作不影響這一個
  assert.equal(bar(task('in_review'), just({ taskId: '99' })), '');
});

test('結果條：解除阻塞之後顯示，任務之後又受阻就收起來', () => {
  const j = just({ action: 'unblock', fromState: 'blocked' });
  assert.match(bar(task('blocked'), j), /✓ 已解除阻塞/);
  assert.match(bar(task('ready'), { ...j, synced: true }), /✓ 已解除阻塞/);
  assert.equal(bar(task('blocked'), { ...j, synced: true }), '');
});
