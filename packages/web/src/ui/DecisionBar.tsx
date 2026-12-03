import type { Review, Task } from '@agent-pm/core';
import { fmtTime } from '../theme.ts';

/** 側欄裡按下「批准 / 退回 / 解除阻塞」之後給人看的反饋。
 *
 *  以前按下去之後，按鈕只是變淡幾秒（hub 模式要合併 PR、寫回 GitHub、再同步一次），
 *  回來之後審閱區直接消失，「通過」記在最下面的 Review 記錄裡，看起來像沒反應。
 *  現在：處理中按鈕寫明「批准中…」並轉圈；完成後側欄頂部固定一條結果。 */

export type SideAction = 'approve' | 'reject' | 'unblock';

export const PENDING_LABEL: Record<SideAction, string> = {
  approve: '批准中…',
  reject: '退回中…',
  unblock: '送出中…',
};

/** 本機管理端的 review 接口額外回傳的結果（apm 的 ReviewResult）。示範模式和舊的協調服務沒有這一欄 */
export interface ReviewOutcome {
  merged?: boolean;
  pr_url?: string | null;
  unlocked?: (number | string)[];
  delivered?: boolean;
}

/** 剛在這個側欄裡做完的動作 */
export interface JustDone {
  taskId: string;
  action: SideAction;
  /** 按下時任務的狀態。畫面還沒同步到新狀態前（synced 為 false），按鈕先鎖住，結果條先用這裡的資訊 */
  fromState: Task['state'];
  synced: boolean;
  reviewer: string;
  at: number;
  outcome?: ReviewOutcome;
}

/** 任務現在的狀態是不是最後一次 review 造成的：批准後是 done，退回後是 changes_requested */
export function currentDecision(task: Task): Review | null {
  const last = task.reviews.at(-1);
  if (!last) return null;
  if (last.decision === 'approve' && task.state === 'done') return last;
  if (last.decision === 'reject' && task.state === 'changes_requested') return last;
  return null;
}

/** 批准之後的連帶結果，一句一行 */
export function outcomeLines(o: ReviewOutcome | undefined, titleOf: (id: string) => string | undefined): string[] {
  if (!o) return [];
  const lines: string[] = [];
  if (o.merged) lines.push('PR 已合併');
  else if (o.pr_url) lines.push('PR 沒有自動合併，需要的話到 GitHub 上處理');
  if (o.unlocked?.length) lines.push(`解鎖了下游任務：${o.unlocked.map((n) => titleOf(String(n)) ?? `#${n}`).join('、')}`);
  if (o.delivered) lines.push('項目裡的任務全部完成，已經交付');
  return lines;
}

/** 側欄頂部的結果條。批准、退回的結果從任務的 review 記錄算出來，重新整理頁面也還在；
 *  PR 合併、解鎖下游這些連帶結果只有剛在這裡按下時才知道 */
export function DecisionBar({
  task,
  just,
  titleOf,
}: {
  task: Task;
  just: JustDone | null;
  titleOf: (id: string) => string | undefined;
}) {
  const mine = just && just.taskId === task.id ? just : null;
  if (mine?.action === 'unblock') {
    if (mine.synced && task.state === 'blocked') return null;
    return (
      <div className="decision-bar ok" role="status">
        <b>✓ 已解除阻塞</b>
        <span className="muted">任務放回任務池，等 worker 領取 · {fmtTime(mine.at)}</span>
      </div>
    );
  }
  const d = currentDecision(task);
  const fallback = mine && !mine.synced ? mine : null;
  const decision = d?.decision ?? fallback?.action;
  if (decision !== 'approve' && decision !== 'reject') return null;
  const who = d?.reviewer ?? fallback!.reviewer;
  const at = d?.at ?? fallback!.at;
  const lines = decision === 'approve' && mine?.action === 'approve' ? outcomeLines(mine.outcome, titleOf) : [];
  return (
    <div className={`decision-bar ${decision === 'approve' ? 'ok' : 'back'}`} role="status">
      <b>{decision === 'approve' ? '✓ 已批准' : '↩ 已退回，等 worker 修改'}</b>
      <span className="muted">
        {who} · {fmtTime(at)}
      </span>
      {lines.length > 0 && (
        <ul>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 按鈕裡的轉圈 */
export function Spinner() {
  return <span className="spin" aria-hidden="true" />;
}
