/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PmEvent, Task } from '@agent-pm/core';
import { reviewQueue, taskBefore } from './store.ts';

const task = (id: string, state: Task['state'], extra: Partial<Task> = {}): Task =>
  ({ id, state, progress: 0, reviews: [], updated_at: 0, result: null, ...extra }) as unknown as Task;
const ev = (id: number, e: Partial<PmEvent>): PmEvent => ({ id, ts: id, type: 'task_claimed', message: '', ...e }) as PmEvent;

test('回放：找到這一步之前任務的樣子（建項目時的初始任務也算）', () => {
  const events = [
    ev(1, { type: 'project_created', tasks: [task('7', 'ready')] }),
    ev(2, { task_id: '7', task: task('7', 'claimed') }),
    ev(3, { task_id: '7', task: task('7', 'claimed', { progress: 40 }) }),
  ];
  assert.equal(taskBefore(events, 3, '7')?.progress, 0);
  assert.equal(taskBefore(events, 2, '7')?.state, 'ready');
  assert.equal(taskBefore(events, 1, '7'), null);
});

test('待 review 隊列：先交付的排前面', () => {
  const r = (at: number) => ({ summary: '', submitted_by: 'w', submitted_at: at });
  const q = reviewQueue({
    projects: {},
    workers: {},
    tasks: {
      a: task('a', 'in_review', { result: r(30) }),
      b: task('b', 'in_review', { result: r(10) }),
      c: task('c', 'claimed'),
    },
  });
  assert.deepEqual(q.map((t) => t.id), ['b', 'a']);
});
