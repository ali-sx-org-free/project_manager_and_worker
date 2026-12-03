import { useEffect, useRef, useState } from 'react';
import {
  briefResultSummary,
  extractStructuredResult,
  INTERRUPT_LABEL,
  PRIORITY_LABEL,
  reviewCommentWithChecks,
  ROLE_LABEL,
  TASK_STATES,
  type PmEvent,
  type Project,
  type Task,
  type TaskState,
} from '@agent-pm/core';
import { backend } from '../backend.ts';
import { fx, reviewQueue, sortedProjects, taskBefore, useRole, useStore, useWorld, visibleProjects, workerOrder, type World } from '../store.ts';
import { EVENT_COLOR, STATE_META, WORKER_COLORS, fmtDateTime, fmtTime } from '../theme.ts';
import { DecisionBar, outcomeLines, PENDING_LABEL, Spinner, type JustDone, type ReviewOutcome, type SideAction } from './DecisionBar.tsx';
import { DeliveryCard } from './DeliveryCard.tsx';
import { Markdown } from './Markdown.tsx';

export function StatePill({ state }: { state: TaskState }) {
  const m = STATE_META[state];
  return (
    <span className="pill" style={{ '--c': m.color } as React.CSSProperties}>
      <i />
      {m.label}
    </span>
  );
}

function progress(world: World, projectId?: string) {
  const tasks = Object.values(world.tasks).filter((t) => !projectId || t.project_id === projectId);
  return { done: tasks.filter((t) => t.state === 'done').length, total: tasks.length };
}

// ───────────────────────── 頂欄 ─────────────────────────

const fmtShortAge = (sec: number | null) => {
  if (sec === null) return '同步中';
  if (sec < 60) return `${sec}s 前`;
  return `${Math.floor(sec / 60)}m 前`;
};

function HubSyncBtn() {
  const hub = useStore((s) => s.hub);
  const hubOpen = useStore((s) => s.hubOpen);
  const set = useStore((s) => s.set);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 2000);
    return () => clearInterval(t);
  }, []);
  if (!hub) return null;
  const age = hub.last_sync ? Math.max(0, Math.round((Date.now() - hub.last_sync) / 1000)) : null;
  const stale = !hub.error && age !== null && age > 60;
  const cls = hub.error ? 'err' : stale ? 'stale' : 'live';
  const shortRepo = hub.name.includes('/') ? hub.name.split('/').pop() : hub.name;
  const badge = hub.error ? '同步異常' : stale ? `滯後 ${fmtShortAge(age)}` : fmtShortAge(age);
  const tip = hub.error
    ? `Hub ${hub.name} · 同步失敗：${hub.error}`
    : `Hub ${hub.name} · 上次同步 ${fmtShortAge(age)}${hub.syncing ? '（同步中）' : ''}`;
  return (
    <button className={`mode ${cls} hubbtn`} onClick={() => set({ hubOpen: !hubOpen })} title={tip}>
      <i />
      <span className="hub-repo">{shortRepo}</span>
      <em className="hub-age">{badge}</em>
    </button>
  );
}

/** 頂欄的「待 review N」：點一下打開最早交付的那個，審完會自動跳到下一個 */
function ReviewQueueBtn() {
  const world = useWorld();
  const replayIdx = useStore((s) => s.replayIdx);
  const set = useStore((s) => s.set);
  const queue = reviewQueue(world);
  if (replayIdx !== null || !queue.length) return null;
  return (
    <button className="ghost review-queue-btn" title={`最早的一個：${queue[0].title}`} onClick={() => set({ selected: queue[0].id })}>
      <i />
      待 review <b>{queue.length}</b>
    </button>
  );
}

export function TopBar() {
  const world = useWorld();
  const mode = useStore((s) => s.mode);
  const view = useStore((s) => s.view);
  const focus = useStore((s) => s.focus);
  const hideDelivered = useStore((s) => s.hideDelivered);
  const set = useStore((s) => s.set);
  const [speed, setSpeed] = useState(1);
  const allProjects = sortedProjects(world);
  const projects = visibleProjects(world, hideDelivered, focus);
  const activeCount = allProjects.filter((p) => p.status !== 'delivered').length;
  const deliveredCount = allProjects.length - activeCount;
  const visibleIds = new Set(projects.map((p) => p.id));
  const shownTasks = Object.values(world.tasks).filter((t) => visibleIds.has(t.project_id));
  const all = { done: shownTasks.filter((t) => t.state === 'done').length, total: shownTasks.length };
  const me = useStore((s) => s.me);
  const canSwitch = !!me && (me.user.admin || !!me.acting_for);
  const others = useStore((s) => s.roster).filter((u) => !u.admin);
  const hub = useStore((s) => s.hub);

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" aria-hidden="true" />
        <div>
          <strong>Agent PM</strong>
          <small>多 Agent 項目管理</small>
        </div>
      </div>

      <nav className="tabs" aria-label="項目">
        <button className={focus === 'all' ? 'on' : ''} onClick={() => set({ focus: 'all' })}>
          全部
          <em>
            {all.done}/{all.total}
          </em>
        </button>
        {deliveredCount > 0 && activeCount > 0 && (
          <button
            className={`toggle-del ${!hideDelivered ? 'on' : ''}`}
            title={hideDelivered ? '點擊展開已交付的歷史項目' : '點擊隱藏已交付的歷史項目'}
            onClick={() => {
              const next = !hideDelivered;
              const focusDelivered = next && focus !== 'all' && world.projects[focus]?.status === 'delivered';
              set({ hideDelivered: next, ...(focusDelivered ? { focus: 'all' } : {}) });
            }}
          >
            {hideDelivered ? `已交付 +${deliveredCount}` : `隱藏已交付 (${deliveredCount})`}
          </button>
        )}
        {projects.map((p) => {
          const pr = progress(world, p.id);
          return (
            <button key={p.id} className={focus === p.id ? 'on' : ''} title={p.title} onClick={() => set({ focus: p.id })}>
              <i style={{ background: p.kind === 'dev' ? '#3b9dff' : '#3ddc97' }} />
              <span className="tab-title">{p.title}</span>
              <em>{p.status === 'delivered' ? '已交付' : `${pr.done}/${pr.total}`}</em>
              <em className={`prio p${p.priority}`} title={`優先級 ${p.priority}`}>
                {PRIORITY_LABEL[p.priority] ?? p.priority}
              </em>
            </button>
          );
        })}
      </nav>

      <div className="right">
        {me &&
          (canSwitch && others.length > 0 ? (
            <label className="ident" title="換成別人的視角：只看得到他參與的項目">
              視角
              <select value={me.acting_for ? me.user.id : ''} onChange={(e) => backend.viewAs(e.target.value || null)}>
                <option value="">{me.acting_for?.name ?? me.user.name}（全部）</option>
                {others.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            me.auth && <span className="ident">{me.user.name}</span>
          ))}
        {mode === 'demo' && (
          <button
            className="ghost"
            title="模擬速度"
            onClick={() => {
              const next = speed >= 4 ? 1 : speed * 2;
              setSpeed(next);
              if (backend.sim) backend.sim.speed = next;
            }}
          >
            速度 ×{speed}
          </button>
        )}
        <ReviewQueueBtn />
        {hub && mode === 'live' ? (
          <HubSyncBtn />
        ) : (
          <span className={`mode ${mode}`}>
            <i />
            {mode === 'live' ? '實時連線' : mode === 'demo' ? '瀏覽器內模擬' : mode === 'denied' ? 'token 無效' : '連線中…'}
          </span>
        )}
        <div className="seg" role="tablist" aria-label="視圖">
          <button className={view === '3d' ? 'on' : ''} onClick={() => set({ view: '3d' })}>
            3D
          </button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => set({ view: 'list' })}>
            列表
          </button>
        </div>
      </div>
    </header>
  );
}

// ───────────────────────── 圖例（支持點擊高亮篩選） ─────────────────────────

export function Legend() {
  const world = useWorld();
  const focus = useStore((s) => s.focus);
  const hideDelivered = useStore((s) => s.hideDelivered);
  const stateFilter = useStore((s) => s.stateFilter);
  const set = useStore((s) => s.set);
  const visibleIds = new Set(visibleProjects(world, hideDelivered, focus).map((p) => p.id));
  const tasks = Object.values(world.tasks).filter((t) =>
    focus === 'all' ? visibleIds.has(t.project_id) : t.project_id === focus,
  );
  return (
    <div className="legend" role="group" aria-label="按狀態高亮篩選">
      {TASK_STATES.map((s) => {
        const count = tasks.filter((t) => t.state === s).length;
        const active = stateFilter === s;
        return (
          <button
            key={s}
            className={`legend-btn ${active ? 'on' : ''} ${count === 0 && !active ? 'zero' : ''}`}
            style={{ '--c': STATE_META[s].color } as React.CSSProperties}
            title={active ? '點擊取消篩選' : `點擊高亮「${STATE_META[s].label}」節點`}
            onClick={() => set({ stateFilter: active ? null : s })}
          >
            <i />
            {STATE_META[s].label}
            <b>{count}</b>
          </button>
        );
      })}
      {stateFilter && (
        <button className="legend-clear" onClick={() => set({ stateFilter: null })}>
          清除篩選
        </button>
      )}
    </div>
  );
}

// ───────────────────────── 動態 ─────────────────────────

const ALERT_EVENTS = new Set(['task_blocked', 'lease_expired', 'review_rejected', 'worker_offline', 'task_released']);

export function Feed() {
  const events = useStore((s) => s.events);
  const replayIdx = useStore((s) => s.replayIdx);
  const set = useStore((s) => s.set);
  const [onlyAlerts, setOnlyAlerts] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const shown = (replayIdx === null ? events : events.slice(0, replayIdx))
    .filter((e) => e.type !== 'task_checkpoint' && e.message && (!onlyAlerts || ALERT_EVENTS.has(e.type)))
    .slice(-12)
    .reverse();
  return (
    <aside className="feed" aria-label="動態">
      <div className="feed-head">
        <h3>動態</h3>
        <div className="feed-tabs">
          <button className={!onlyAlerts ? 'on' : ''} onClick={() => setOnlyAlerts(false)}>
            全部
          </button>
          <button className={onlyAlerts ? 'on' : ''} onClick={() => setOnlyAlerts(true)}>
            告警
          </button>
        </div>
      </div>
      {shown.length === 0 && <p className="muted">{onlyAlerts ? '暫無告警事件' : '等待第一個事件…'}</p>}
      <ul>
        {shown.map((e, i) => {
          const isLong = e.message.length > 52;
          const isOpen = !!expanded[e.id];
          return (
            <li key={e.id} className={replayIdx !== null && i === 0 ? 'current' : undefined}>
              <i style={{ background: EVENT_COLOR[e.type] ?? '#8b98b5' }} />
              <time title={new Date(e.ts).toLocaleString('zh-Hant')}>{fmtDateTime(e.ts)}</time>
              <div className="feed-msg">
                {e.task_id ? (
                  <button
                    className={`link ${isLong && !isOpen ? 'feed-clamp' : ''}`}
                    onClick={() => set({ selected: e.task_id })}
                  >
                    {e.message}
                  </button>
                ) : (
                  <span className={isLong && !isOpen ? 'feed-clamp' : ''}>{e.message}</span>
                )}
                {isLong && (
                  <button
                    className="feed-more"
                    onClick={() => setExpanded((m) => ({ ...m, [e.id]: !m[e.id] }))}
                  >
                    {isOpen ? '收起' : '展開'}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

// ───────────────────────── 右側工作台總覽（待辦隊列 + Worker 面板） ─────────────────────────

const QUEUE_ORDER: Record<TaskState, number> = {
  blocked: 0,
  in_review: 1,
  changes_requested: 2,
  claimed: 3,
  ready: 4,
  pending: 5,
  done: 6,
};

export function OverviewPanel() {
  const world = useWorld();
  const focus = useStore((s) => s.focus);
  const hideDelivered = useStore((s) => s.hideDelivered);
  const open = useStore((s) => s.overviewOpen);
  const set = useStore((s) => s.set);

  const visibleIds = new Set(visibleProjects(world, hideDelivered, focus).map((p) => p.id));
  const queue = Object.values(world.tasks)
    .filter((t) => (focus === 'all' ? visibleIds.has(t.project_id) : t.project_id === focus) && t.state !== 'done')
    .sort((a, b) => QUEUE_ORDER[a.state] - QUEUE_ORDER[b.state] || a.id.localeCompare(b.id));
  const workers = Object.values(world.workers).sort((a, b) => {
    const ao = a.status === 'online' ? 0 : 1;
    const bo = b.status === 'online' ? 0 : 1;
    return ao - bo || a.registered_at - b.registered_at || a.id.localeCompare(b.id);
  });
  const onlineCount = workers.filter((w) => w.status === 'online').length;
  const colorIdx = workerOrder(world);

  if (!open) {
    return (
      <button className="overview-toggle ghost" onClick={() => set({ overviewOpen: true })}>
        工作台 · {queue.length} 待辦 / {onlineCount}/{workers.length} Worker
      </button>
    );
  }

  return (
    <aside className="overview" aria-label="工作台總覽">
      <div className="feed-head">
        <h3>工作台</h3>
        <button className="feed-more" onClick={() => set({ overviewOpen: false })}>
          收起
        </button>
      </div>

      <section className="ov-sec">
        <div className="ov-title">
          <span>待辦與進行中</span>
          <em>{queue.length}</em>
        </div>
        {queue.length === 0 ? (
          <p className="muted ov-empty">當前沒有未完成任務</p>
        ) : (
          <ul className="ov-list">
            {queue.slice(0, 8).map((t) => (
              <li key={t.id}>
                <button className="ov-task" onClick={() => set({ selected: t.id })}>
                  <i style={{ background: STATE_META[t.state].color }} />
                  <div className="ov-task-main">
                    <span className="ov-task-title">{t.title}</span>
                    <small>
                      {STATE_META[t.state].label}
                      {t.progress > 0 && t.progress < 100 ? ` ${t.progress}%` : ''}
                      {t.labels.length ? ` · ${t.labels.join(', ')}` : ''}
                    </small>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ov-sec">
        <div className="ov-title">
          <span>Worker 狀態</span>
          <em>
            {onlineCount}/{workers.length} 在線
          </em>
        </div>
        {workers.length === 0 ? (
          <p className="muted ov-empty">暫無註冊 Worker</p>
        ) : (
          <ul className="ov-workers">
            {workers.map((w) => {
              const offline = w.status === 'offline';
              const curTask = w.current_task ? world.tasks[w.current_task] : null;
              const i = colorIdx.indexOf(w.id);
              return (
                <li key={w.id} className={offline ? 'offline' : ''}>
                  <div className="ov-w-head">
                    <i style={{ background: offline ? '#5d6a86' : WORKER_COLORS[i % WORKER_COLORS.length] }} />
                    <strong title={`${w.name} (${w.machine})`}>{w.name}</strong>
                    <span className={`ov-badge ${offline ? 'off' : curTask ? 'busy' : 'idle'}`}>
                      {offline ? '離線' : curTask ? '執行中' : '閒置'}
                    </span>
                  </div>
                  {curTask && (
                    <button className="ov-w-task link" onClick={() => set({ selected: curTask.id })}>
                      → {curTask.title}
                    </button>
                  )}
                  <div className="chips ov-chips">
                    {w.labels.length > 0 ? w.labels.map((l) => <span key={l}>{l}</span>) : <small className="muted">無能力標籤</small>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}

// ───────────────────────── 時間軸回放 ─────────────────────────

const REPLAY_SPEEDS = [1, 2, 4, 8];

/** 回放這一步改了什麼：任務狀態、進度的前後對比 */
function replayChange(events: PmEvent[], idx: number, e: PmEvent): string {
  if (e.type === 'project_created') return `新項目 · ${e.tasks?.length ?? 0} 個任務`;
  if (e.type === 'project_delivered') return '項目交付';
  if (!e.task) return '';
  const before = taskBefore(events, idx, e.task.id);
  if (!before) return `新任務 · ${STATE_META[e.task.state].label}`;
  const parts: string[] = [];
  if (before.state !== e.task.state) parts.push(`${STATE_META[before.state].label} → ${STATE_META[e.task.state].label}`);
  if (before.progress !== e.task.progress) parts.push(`進度 ${before.progress}% → ${e.task.progress}%`);
  if (before.reviews.length < e.task.reviews.length) {
    const r = e.task.reviews.at(-1)!;
    if (r.comment) parts.push(`意見：${r.comment.split('\n')[0].slice(0, 40)}`);
  }
  return parts.join(' · ');
}

export function Timeline() {
  const events = useStore((s) => s.events);
  const replayIdx = useStore((s) => s.replayIdx);
  const set = useStore((s) => s.set);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const value = replayIdx ?? events.length;
  const at = replayIdx !== null && value > 0 ? events[Math.min(value, events.length) - 1] : undefined;
  const go = (v: number) => set({ replayIdx: v >= events.length ? null : Math.max(0, v) });

  // 播放：一步一步往前走，走到最後回到實時
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const { replayIdx: cur, events: all, set: put } = useStore.getState();
      if (cur === null || cur + 1 >= all.length) {
        setPlaying(false);
        put({ replayIdx: null });
        return;
      }
      put({ replayIdx: cur + 1 });
    }, 1200 / speed);
    return () => clearInterval(timer);
  }, [playing, speed]);

  // 回放走到哪一步，那一步改到的任務就在 3D 場景裡閃一下
  const atTask = at?.task_id;
  useEffect(() => {
    if (atTask) fx.flashes.set(atTask, performance.now());
  }, [replayIdx, atTask]);

  const change = at ? replayChange(events, value, at) : '';
  return (
    <>
      {at && (
        <div className="replay-caption" role="status">
          <time>{fmtDateTime(at.ts)}</time>
          {at.task_id ? (
            <button className="link" onClick={() => set({ selected: at.task_id })}>
              {at.message}
            </button>
          ) : (
            <span>{at.message}</span>
          )}
          {change && <em>{change}</em>}
        </div>
      )}
      <div className="timeline">
        <label htmlFor="replay">回放</label>
        <div className="replay-btns">
          <button className="ghost" title="上一步" disabled={!events.length || value === 0} onClick={() => go(value - 1)}>
            ‹
          </button>
          <button
            className="ghost"
            title={playing ? '暫停' : replayIdx === null ? '從頭播放' : '繼續播放'}
            disabled={!events.length}
            onClick={() => {
              if (!playing && replayIdx === null) set({ replayIdx: 0 });
              setPlaying(!playing);
            }}
          >
            {playing ? '⏸' : '▶'}
          </button>
          <button className="ghost" title="下一步" disabled={replayIdx === null} onClick={() => go(value + 1)}>
            ›
          </button>
          <button className="ghost" title="播放速度" onClick={() => setSpeed(REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(speed) + 1) % REPLAY_SPEEDS.length])}>
            ×{speed}
          </button>
        </div>
        <input
          id="replay"
          type="range"
          min={0}
          max={events.length}
          value={value}
          onChange={(e) => go(Number(e.target.value))}
        />
        <span className="when">{replayIdx === null ? '實時' : at ? `第 ${value}/${events.length} 條` : '起點'}</span>
        {replayIdx !== null && (
          <button
            className="ghost"
            onClick={() => {
              setPlaying(false);
              set({ replayIdx: null });
            }}
          >
            回到實時
          </button>
        )}
      </div>
    </>
  );
}

// ───────────────────────── 任務側邊欄 ─────────────────────────

function LeaseCountdown({ task }: { task: Task }) {
  const [, force] = useState(0);
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);
  if (!task.lease_expires_at) return null;
  const left = Math.max(0, Math.round((task.lease_expires_at - Date.now()) / 1000));
  return <span className="muted">租約剩 {left} 秒（心跳會續約）</span>;
}

export function SidePanel() {
  const world = useWorld();
  const selected = useStore((s) => s.selected);
  const sideWide = useStore((s) => s.sideWide);
  const events = useStore((s) => s.events);
  const replayIdx = useStore((s) => s.replayIdx);
  const set = useStore((s) => s.set);
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  // 正在等服務端回來的動作：按鈕寫「批准中…」並轉圈，其他按鈕一起鎖住
  const [pending, setPending] = useState<SideAction | null>(null);
  const busy = pending !== null;
  // 剛在這裡做完的動作：側欄頂部的結果條用它，畫面同步到新狀態前按鈕也先鎖住
  const [just, setJust] = useState<JustDone | null>(null);
  const sideRef = useRef<HTMLElement>(null);
  const [expandedLogs, setExpandedLogs] = useState<Record<number, boolean>>({});
  // 「需要你手動確認」的勾選，換任務或 worker 重新交付時清空
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const [confirmApprove, setConfirmApprove] = useState(false);
  // 審完自動跳到下一個時，在下一個任務上方說一聲剛才審了什麼
  const [notice, setNotice] = useState<{ on: string; text: string } | null>(null);
  const role = useRole(selected ? world.tasks[selected]?.project_id : undefined);
  const submittedAt = selected ? world.tasks[selected]?.result?.submitted_at : undefined;
  const selectedState = selected ? world.tasks[selected]?.state : undefined;

  useEffect(() => {
    // Esc 關閉側欄；正在輸入框裡打字時不關，免得寫了一半的 review 意見丟掉
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !useStore.getState().selected) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.isContentEditable)) {
        el.blur();
        return;
      }
      useStore.getState().set({ selected: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    setComment('');
    setError('');
    setExpandedLogs({});
    setJust(null);
  }, [selected]);
  useEffect(() => {
    // 畫面收到新狀態了：之後結果條只看任務本身，按鈕也不再為這次動作鎖住
    if (just && !just.synced && just.taskId === selected && selectedState !== just.fromState) setJust({ ...just, synced: true });
  }, [just, selected, selectedState]);
  useEffect(() => {
    setChecked({});
    setConfirmApprove(false);
  }, [selected, submittedAt]);

  const task = selected ? world.tasks[selected] : undefined;
  if (!task) return null;
  const project = world.projects[task.project_id];
  const workers = Object.values(world.workers).sort((a, b) => a.registered_at - b.registered_at || a.id.localeCompare(b.id));
  const who = (id: string | null | undefined) => {
    const i = workers.findIndex((w) => w.id === id);
    if (i < 0) return id ?? '—';
    return (
      <span className="who">
        <i style={{ background: WORKER_COLORS[i % WORKER_COLORS.length] }} />
        {workers[i].name} · {workers[i].machine}
      </span>
    );
  };
  const history = (replayIdx === null ? events : events.slice(0, replayIdx))
    .filter((e) => e.task_id === task.id && e.type !== 'task_checkpoint')
    .slice(-8);
  const name = (id: string) => workers.find((w) => w.id === id)?.name ?? id;
  const dot = (id: string) => {
    const i = workers.findIndex((w) => w.id === id);
    return i < 0 ? '#8b98b5' : WORKER_COLORS[i % WORKER_COLORS.length];
  };
  const hands = new Set(task.worklog.map((e) => e.worker_id)).size;
  const replaying = replayIdx !== null;
  const canManage = role === 'manager';
  const reviewTop = task.state === 'in_review' && !!task.result;
  const queue = reviewQueue(world);
  const queueAt = queue.findIndex((t) => t.id === task.id);
  const manualChecks = task.result ? extractStructuredResult(task.result).manualChecks : [];
  const unchecked = manualChecks.filter((_, i) => !checked[i]).length;
  /** 把勾選結果附在 review 意見後面，記進 hub。退回時只有勾過的才附（告訴 worker 哪些已經沒問題） */
  const reviewComment = (decision: 'approve' | 'reject') => reviewCommentWithChecks(comment, manualChecks, (i) => !!checked[i], decision);
  const titleOf = (id: string) => world.tasks[id]?.title;
  /** 這次動作送出了、但畫面還沒同步到新狀態：先鎖住按鈕，免得同一個任務被按兩次 */
  const awaiting = just && just.taskId === task.id && !just.synced ? just : null;
  const locked = busy || !!awaiting;
  /** 按鈕上的字：處理中寫「…中」並轉圈；送出了但畫面還沒同步，寫「同步中」 */
  const btnLabel = (kind: SideAction, normal: string) =>
    pending === kind ? (
      <>
        <Spinner />
        {PENDING_LABEL[kind]}
      </>
    ) : awaiting?.action === kind ? (
      '已送出，畫面同步中…'
    ) : (
      normal
    );
  /** 做完之後留在原地：記下結果、把側欄捲回頂部，讓結果條在視線裡 */
  const stayWithResult = (action: SideAction, fromState: TaskState, outcome?: ReviewOutcome) => {
    // 等待期間已經切去看別的任務了：不要把結果條和捲動套到那個任務上
    if (useStore.getState().selected !== task.id) return;
    setJust({ taskId: task.id, action, fromState, synced: false, reviewer: '你', at: Date.now(), outcome });
    sideRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };
  /** review 成功後跳到隊列裡的下一個（沒有就留在原地，頂部顯示結果） */
  const review = async (decision: 'approve' | 'reject') => {
    const rest = queue.filter((t) => t.id !== task.id);
    const next = rest[Math.max(0, queueAt)] ?? rest[0];
    const fromState = task.state;
    const res = await act(decision, () => backend.api!.review(task.id, { reviewer: '你', decision, comment: reviewComment(decision) }));
    if (!res) return;
    // 本機管理端會一起回傳 PR 合併了沒、解鎖了哪些下游；示範模式和舊的協調服務沒有
    const outcome = (res.value as Task & { outcome?: ReviewOutcome }).outcome;
    if (next && !useStore.getState().replayIdx) {
      const extra = decision === 'approve' ? outcomeLines(outcome, titleOf) : [];
      setNotice({
        on: next.id,
        text: `已${decision === 'approve' ? '批准' : '退回'}「${task.title}」${extra.length ? `（${extra.join('，')}）` : ''}。這是下一個待 review 的任務（還有 ${rest.length} 個）。`,
      });
      set({ selected: next.id });
      return;
    }
    stayWithResult(decision, fromState, outcome);
  };
  const approve = () => {
    // 還有沒勾的項目：第一次按只提醒，再按一次才批准
    if (unchecked > 0 && !confirmApprove) {
      setConfirmApprove(true);
      return;
    }
    void review('approve');
  };
  const unblock = async () => {
    const fromState = task.state;
    if (await act('unblock', () => backend.api!.unblock(task.id, '你'))) stayWithResult('unblock', fromState);
  };

  /** 送出一個動作。成功回傳 { value }，失敗回傳 null（錯誤顯示在按鈕上方） */
  const act = async <T,>(kind: SideAction, fn: () => Promise<T>): Promise<{ value: T } | null> => {
    if (!backend.api) return null;
    setPending(kind);
    setError('');
    setNotice(null);
    try {
      const value = await fn();
      setComment('');
      return { value };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setPending(null);
    }
  };
  const errorLine = error && (
    <p className="warn action-error" role="alert">
      沒有成功：{error}
    </p>
  );
  const pendingHint = busy && <p className="muted pending-hint">處理中，完成後側欄頂部會顯示結果</p>;

  const reviewActions = (
    <>
      {!replaying && !canManage && (task.state === 'in_review' || task.state === 'blocked') && (
        <p className="muted">
          你在這個項目裡是{role ? ROLE_LABEL[role] : '訪客'}，只有負責人可以{task.state === 'blocked' ? '解除阻塞' : ' review'}。
        </p>
      )}
      {!replaying && canManage && task.state === 'in_review' && (
        <div className="actions">
          <textarea
            id="review-comment"
            placeholder="review 意見。退回時必填：哪條驗收標準沒達到、要怎麼改（worker 會照著改）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
          />
          {errorLine}
          <div className="row">
            <button className={`approve ${confirmApprove ? 'confirm' : ''}`} disabled={locked} aria-busy={pending === 'approve'} onClick={approve}>
              {btnLabel('approve', confirmApprove ? `還有 ${unchecked} 項沒確認，仍然批准` : unchecked ? `批准（${unchecked} 項未確認）` : '批准')}
            </button>
            <button
              className="reject"
              disabled={locked || !comment.trim()}
              aria-busy={pending === 'reject'}
              title={comment.trim() ? undefined : '先在上面寫退回原因'}
              onClick={() => void review('reject')}
            >
              {btnLabel('reject', '退回')}
            </button>
          </div>
          {pendingHint}
          {confirmApprove && !busy && <p className="warn">「需要你手動確認」還有 {unchecked} 項沒勾。批准後，勾選結果會一起記在 review 記錄裡。</p>}
        </div>
      )}
      {!replaying && canManage && task.state === 'blocked' && (
        <div className="actions">
          {errorLine}
          <button className="approve" disabled={locked} aria-busy={pending === 'unblock'} onClick={() => void unblock()}>
            {btnLabel('unblock', '解除阻塞，放回任務池')}
          </button>
          {pendingHint}
        </div>
      )}
      {/* 送出時任務剛好被別人改了狀態，上面的按鈕都不在了：錯誤原因還是要看得到 */}
      {!(canManage && !replaying && (task.state === 'in_review' || task.state === 'blocked')) && errorLine}
    </>
  );

  return (
    <aside className="side" aria-label="任務詳情" ref={sideRef}>
      <header>
        <StatePill state={task.state} />
        <div className="side-head-actions">
          <button
            className="side-wide-btn"
            title={sideWide ? '收窄側欄' : '寬屏閱讀'}
            onClick={() => set({ sideWide: !sideWide })}
          >
            {sideWide ? '收窄' : '寬屏'}
          </button>
          <button className="close" aria-label="關閉" onClick={() => set({ selected: null })}>
            ×
          </button>
        </div>
      </header>
      {queueAt >= 0 && queue.length > 1 && (
        <nav className="queue-nav" aria-label="待 review 隊列">
          <button className="ghost" disabled={queueAt === 0} onClick={() => set({ selected: queue[queueAt - 1].id })}>
            ‹ 上一個
          </button>
          <span>
            待 review 第 {queueAt + 1}/{queue.length} 個
          </span>
          <button className="ghost" disabled={queueAt === queue.length - 1} onClick={() => set({ selected: queue[queueAt + 1].id })}>
            下一個 ›
          </button>
        </nav>
      )}
      {notice?.on === task.id && <p className="notice">{notice.text}</p>}
      <DecisionBar task={task} just={just} titleOf={titleOf} />
      <h2>{task.title}</h2>
      <p className="muted">
        {project?.title} · <code>{task.project_key}/{task.key}</code>
        {(task as Task & { url?: string }).url && (
          <>
            {' · '}
            <a href={(task as Task & { url?: string }).url} target="_blank" rel="noreferrer">
              在 GitHub 上打開 #{task.id}
            </a>
          </>
        )}
      </p>
      {(task as Task & { human_review?: boolean }).human_review && <p className="warn">這個任務必須由人批准（review:human）</p>}

      {reviewTop && task.result && (
        <div className="review-stage">
          <DeliveryCard
            taskId={task.id}
            result={task.result}
            submitterName={name(task.result.submitted_by)}
            prominent
            checked={checked}
            onToggle={
              canManage && !replaying
                ? (i) => {
                    setChecked((prev) => ({ ...prev, [i]: !prev[i] }));
                    setConfirmApprove(false);
                  }
                : undefined
            }
          />
          {reviewActions}
        </div>
      )}

      {task.state === 'blocked' && task.blocked_reason && (
        <div className="review-stage blocked-stage">
          <div className="dc-manual">
            <div className="dc-manual-head">
              <span>⛔ 任務受阻，等待處理</span>
            </div>
            <Markdown text={task.blocked_reason} />
          </div>
          {reviewActions}
        </div>
      )}

      <dl>
        <dt>描述</dt>
        <dd>{task.description ? <Markdown text={task.description} /> : '—'}</dd>
        <dt>驗收標準</dt>
        <dd>{task.acceptance ? <Markdown text={task.acceptance} /> : '—'}</dd>
        <dt>需要的能力</dt>
        <dd className="chips">
          {task.labels.length ? task.labels.map((l) => <span key={l}>{l}</span>) : '不限'}
        </dd>
        <dt>依賴</dt>
        <dd className="deps">
          {task.deps.length
            ? task.deps.map((d) => (
                <button key={d} className="link" onClick={() => set({ selected: d })}>
                  <i style={{ background: STATE_META[world.tasks[d]?.state ?? 'pending'].color }} />
                  {world.tasks[d]?.title ?? d}
                </button>
              ))
            : '無，可直接開始'}
        </dd>
        <dt>執行者</dt>
        <dd>
          {task.assignee ? who(task.assignee) : task.last_assignee ? <>上一位：{who(task.last_assignee)}</> : '尚未領取'}
          {task.attempt > 0 && <span className="muted"> · 第 {task.attempt} 次領取</span>}
          {task.state === 'claimed' && !replaying && (
            <div>
              <LeaseCountdown task={task} />
            </div>
          )}
        </dd>
        {(task.progress > 0 || task.worklog.length > 0) && (
          <>
            <dt>進度</dt>
            <dd>
              <div className="progress" role="progressbar" aria-valuenow={task.progress} aria-valuemin={0} aria-valuemax={100}>
                <i style={{ width: `${task.progress}%` }} />
              </div>
              <span className="muted">
                {task.progress}% · 分支 <code>{task.branch}</code>
              </span>
            </dd>
          </>
        )}
        {task.blocked_reason && task.state !== 'blocked' && (
          <>
            <dt>受阻原因</dt>
            <dd className="warn">
              <Markdown text={task.blocked_reason} />
            </dd>
          </>
        )}
        {task.result && !reviewTop && (
          <>
            <dt>交付</dt>
            <dd>
              <DeliveryCard taskId={task.id} result={task.result} submitterName={name(task.result.submitted_by)} />
            </dd>
          </>
        )}
        {task.reviews.length > 0 && (
          <>
            <dt>Review 記錄</dt>
            <dd>
              <ul className="reviews">
                {task.reviews.map((r, i) => (
                  <li key={i} className={r.decision}>
                    <b>{r.decision === 'approve' ? '通過' : '退回'}</b> {r.reviewer} · {fmtTime(r.at)}
                    {r.comment && <Markdown text={r.comment} className="review-md" />}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>

      {!reviewTop && task.state !== 'blocked' && reviewActions}

      {task.worklog.length > 0 && (
        <>
          <h3>接力記錄{hands > 1 ? ` · 經過 ${hands} 個 worker` : ''}</h3>
          <ol className="worklog">
            {task.worklog.map((e) => {
              const isLong = e.summary.length > 180 || e.summary.includes('\n');
              const isOpen = !!expandedLogs[e.seq];
              return (
                <li key={e.seq} className={e.kind}>
                  <i style={{ background: dot(e.worker_id) }} />
                  <div>
                    <b>
                      {name(e.worker_id)}
                      {e.kind === 'checkpoint'
                        ? ` · ${e.auto ? '自動檢查點' : '檢查點'}${e.progress !== undefined ? ` ${e.progress}%` : ''}`
                        : ` · 中斷：${INTERRUPT_LABEL[e.reason ?? 'released']}`}
                    </b>
                    <time>{fmtTime(e.at)}</time>
                    {isLong && !isOpen ? (
                      <p className="worklog-clamp">{e.summary}</p>
                    ) : (
                      <Markdown text={e.summary} className="worklog-md" />
                    )}
                    {isLong && (
                      <button
                        className="feed-more"
                        onClick={() => setExpandedLogs((m) => ({ ...m, [e.seq]: !m[e.seq] }))}
                      >
                        {isOpen ? '收起' : '展開完整記錄'}
                      </button>
                    )}
                    {e.next_steps && <p className="muted">接下來：{e.next_steps}</p>}
                    {e.commit && (
                      <p className="muted">
                        commit <code>{e.commit}</code>
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <h3>這個任務的經過</h3>
      <ul className="history">
        {history.length === 0 && <li className="muted">還沒有事件</li>}
        {history.map((e) => (
          <li key={e.id}>
            <i style={{ background: EVENT_COLOR[e.type] ?? '#8b98b5' }} />
            <time>{fmtTime(e.ts)}</time>
            <span>{e.message}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

// ───────────────────────── 項目設定：優先級、並行配額、成員 ─────────────────────────

const running = (world: World, projectId: string) =>
  Object.values(world.tasks).filter((t) => t.project_id === projectId && t.state === 'claimed').length;

/** 負責人可以在這裡調優先級和並行配額，立刻生效；其他人只能看。 */
function ProjectSettings({ project: p, running }: { project: Project; running: number }) {
  const role = useRole(p.id);
  const members = useStore((s) => s.members).filter((m) => m.project_id === p.id);
  const users = useStore((s) => s.users);
  const replaying = useStore((s) => s.replayIdx !== null);
  const [error, setError] = useState('');
  const can = role === 'manager' && !replaying && p.status === 'active';
  const patch = (body: { priority?: number; max_parallel?: number | null }) => {
    setError('');
    backend.api?.updateProject(p.id, body).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };
  const full = p.max_parallel !== null && running >= p.max_parallel;
  return (
    <div className="psettings">
      <label>
        優先級
        <select value={p.priority} disabled={!can} onChange={(e) => patch({ priority: Number(e.target.value) })}>
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {n} · {PRIORITY_LABEL[n]}
            </option>
          ))}
        </select>
      </label>
      <label>
        並行配額
        <select
          value={p.max_parallel ?? ''}
          disabled={!can}
          onChange={(e) => patch({ max_parallel: e.target.value === '' ? null : Number(e.target.value) })}
        >
          <option value="">不限</option>
          <option value="0">0 · 暫停派工</option>
          {[1, 2, 3, 4, 5, 6, 8].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <span className={full ? 'full' : 'muted'}>
        執行中 {running}
        {p.max_parallel !== null ? `/${p.max_parallel}` : ''}
        {full && p.max_parallel !== 0 ? ' · 配額已滿' : ''}
      </span>
      <span className="members">
        成員：
        {members.length === 0 && <em>只有管理員</em>}
        {members.map((m) => (
          <em key={m.user_id}>
            {users[m.user_id]?.name ?? m.user_id} <small>{ROLE_LABEL[m.role]}</small>
          </em>
        ))}
      </span>
      {role && role !== 'manager' && <span className="muted">你是{ROLE_LABEL[role]}，不能改設定</span>}
      {error && <span className="warn">{error}</span>}
    </div>
  );
}

// ───────────────────────── 2D 列表視圖 ─────────────────────────

export function ListView() {
  const world = useWorld();
  const focus = useStore((s) => s.focus);
  const hideDelivered = useStore((s) => s.hideDelivered);
  const selected = useStore((s) => s.selected);
  const set = useStore((s) => s.set);
  const [filter, setFilter] = useState<TaskState | 'all'>('all');
  const projects = visibleProjects(world, hideDelivered, focus).filter((p) => focus === 'all' || p.id === focus);
  const workers = Object.values(world.workers).sort((a, b) => a.registered_at - b.registered_at || a.id.localeCompare(b.id));
  const name = (id: string | null) => workers.find((w) => w.id === id)?.name ?? id ?? '';
  const users = useStore((s) => s.users);

  return (
    <main className="list">
      <div className="filters" role="group" aria-label="按狀態篩選">
        <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
          全部狀態
        </button>
        {TASK_STATES.map((s) => (
          <button
            key={s}
            className={filter === s ? 'on' : ''}
            style={{ '--c': STATE_META[s].color } as React.CSSProperties}
            onClick={() => setFilter(s)}
          >
            <i />
            {STATE_META[s].label}
          </button>
        ))}
      </div>

      {projects.map((p) => {
        const tasks = Object.values(world.tasks).filter(
          (t) => t.project_id === p.id && (filter === 'all' || t.state === filter),
        );
        const pr = progress(world, p.id);
        return (
          <section key={p.id}>
            <h2>
              {p.title}
              <span className="muted">
                <code>{p.key}</code> · {p.kind === 'dev' ? '研發項目' : '日常雜事'} ·{' '}
                {p.status === 'delivered' ? 'PM 已交付' : `${pr.done}/${pr.total} 完成`}
              </span>
            </h2>
            <p className="muted">{p.description}</p>
            <ProjectSettings project={p} running={running(world, p.id)} />
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>任務</th>
                    <th>狀態</th>
                    <th>能力標籤</th>
                    <th>執行者</th>
                    <th className="num">進度</th>
                    <th>依賴</th>
                    <th className="num">領取次數</th>
                    <th>交付</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.length === 0 && (
                    <tr>
                      <td colSpan={8} className="muted">
                        沒有符合篩選的任務
                      </td>
                    </tr>
                  )}
                  {tasks.map((t) => (
                    <tr key={t.id} className={selected === t.id ? 'sel' : ''} onClick={() => set({ selected: t.id })}>
                      <td>
                        <button className="link strong">{t.title}</button>
                      </td>
                      <td>
                        <StatePill state={t.state} />
                      </td>
                      <td>
                        <div className="chips">
                          {t.labels.map((l) => (
                            <span key={l}>{l}</span>
                          ))}
                        </div>
                      </td>
                      <td>{name(t.assignee ?? t.result?.submitted_by ?? null) || '—'}</td>
                      <td className="num">{t.progress > 0 ? `${t.progress}%` : '—'}</td>
                      <td className="muted">{t.deps.map((d) => world.tasks[d]?.title ?? d).join('、') || '—'}</td>
                      <td className="num">{t.attempt}</td>
                      <td title={t.result ? briefResultSummary(t.result, 200) : undefined}>
                        {t.result?.pr_url ? (
                          <a href={t.result.pr_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                            PR #{t.result.pr_url.split('/').pop()}
                          </a>
                        ) : t.result ? (
                          <span className="list-brief">{briefResultSummary(t.result, 32) || '已回報'}</span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      <section>
        <h2>
          Worker
          <span className="muted">{workers.filter((w) => w.status === 'online').length}/{workers.length} 在線</span>
        </h2>
        <div className="workers">
          {workers.map((w, i) => (
            <article key={w.id} className={w.status}>
              <header>
                <i style={{ background: WORKER_COLORS[i % WORKER_COLORS.length] }} />
                <strong>{w.name}</strong>
                <span className="muted">
                  {w.machine}
                  {w.owner && users[w.owner] ? ` · ${users[w.owner].name} 的` : ''}
                </span>
              </header>
              <div className="chips">
                {w.labels.map((l) => (
                  <span key={l}>{l}</span>
                ))}
              </div>
              <p>
                {w.status === 'offline'
                  ? '離線（心跳中斷）'
                  : w.current_task
                    ? `執行中：${world.tasks[w.current_task]?.title ?? w.current_task}`
                    : w.busy_elsewhere
                      ? '忙於你看不到的項目'
                      : '閒置，等待任務'}
              </p>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}

// ───────────────────────── GitHub hub：同步狀態、鎖、名冊（只有連本機管理端時有） ─────────────────────────

const ago = (t: number | null) => {
  if (!t) return '還沒同步';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s} 秒前` : `${Math.round(s / 60)} 分鐘前`;
};

export function HubPanel() {
  const hub = useStore((s) => s.hub);
  const open = useStore((s) => s.hubOpen);
  const set = useStore((s) => s.set);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!hub || !open) return null;
  const run = async (label: string, path: string, body?: unknown, done?: (r: unknown) => string) => {
    setBusy(label);
    setNote('');
    try {
      const r = await backend.hub(path, body);
      setNote(done ? done(r) : `${label}：完成`);
    } catch (err) {
      setNote(`${label}失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy('');
    }
  };
  const live = hub.locks.filter((l) => l.status === 'held' && l.task_open);
  const stale = hub.locks.filter((l) => !l.task_open).length;
  return (
    <aside className="side hubpanel" aria-label="GitHub hub">
      <header>
        <strong>GitHub hub</strong>
        <button className="close" aria-label="關閉" onClick={() => set({ hubOpen: false })}>
          ×
        </button>
      </header>
      <h2>
        <a href={hub.url} target="_blank" rel="noreferrer">
          {hub.name}
        </a>
      </h2>
      <p className="muted">
        以 <b>{hub.me}</b> 的身分{hub.admin ? '（hub 管理員）' : ''} · 每 {Math.round(hub.poll_ms / 1000)} 秒同步 · 上次 {ago(hub.last_sync)}
        {hub.syncing ? ' · 同步中…' : ''}
      </p>
      {hub.private === false && <p className="warn">hub 是公開倉庫！任務正文會被 agent 當作指令執行，請改成 Private。</p>}
      {hub.error && <p className="warn">同步失敗：{hub.error}</p>}
      <dl>
        <dt>內容</dt>
        <dd>
          {hub.counts.projects} 個項目 · {hub.counts.tasks} 個任務 · {hub.counts.comments} 條接力記錄 · 租約 {hub.lease_minutes} 分鐘
        </dd>
        <dt>API 額度</dt>
        <dd>
          {hub.rate ? `本小時還剩 ${hub.rate.remaining} / ${hub.rate.limit}` : '—'}
          <span className="muted">
            {' '}
            · 已發 {hub.requests.total} 個請求，其中 {hub.requests.not_modified} 個沒變化（不算額度）
          </span>
        </dd>
      </dl>
      <div className="actions row">
        <button className="ghost" disabled={!!busy} onClick={() => run('同步', '/api/hub/sync')}>
          立即同步
        </button>
        <button
          className="ghost"
          disabled={!!busy}
          title="讓 status 標籤跟上鎖，補上在 GitHub 網頁上做的 PR review"
          onClick={() => run('對齊', '/api/hub/reconcile', {}, (r) => `對齊：${(r as { changes: unknown[] }).changes.length} 處修正`)}
        >
          對齊標籤
        </button>
        {hub.admin && (
          <button
            className="ghost"
            disabled={!!busy || !stale}
            title="刪掉已關閉任務的鎖分支"
            onClick={() => run('清理', '/api/hub/prune', {}, (r) => `清理：刪了 ${(r as { removed: unknown[] }).removed.length} 條鎖`)}
          >
            清理 {stale} 條舊鎖
          </button>
        )}
      </div>
      {note && <p className="muted">{note}</p>}

      <h3>正在執行（{live.length}）</h3>
      <ul className="history">
        {live.length === 0 && <li className="muted">沒有</li>}
        {live.map((l) => (
          <li key={l.task}>
            <i style={{ background: l.alive ? '#3ddc97' : '#ff5468' }} />
            <span>
              #{l.task} {l.title} · {l.worker}（{l.owner}）第 {l.attempt} 次 ·{' '}
              {l.alive && l.expires_at ? `租約剩 ${Math.max(0, Math.round((l.expires_at - Date.now()) / 1000))} 秒` : '已過期，等人接手'}
              {' '}
              <button
                className="link"
                disabled={!!busy}
                onClick={() => run('收回', `/api/tasks/${l.task}/revoke`, { note: '管理端收回' }, () => `已收回 #${l.task}`)}
              >
                收回
              </button>
            </span>
          </li>
        ))}
      </ul>

      <h3>Worker 名冊（{hub.roster.length}）</h3>
      <ul className="history">
        {hub.roster.length === 0 && <li className="muted">還沒有 worker 加入</li>}
        {hub.roster.map((w) => (
          <li key={w.id}>
            <i style={{ background: w.status === 'left' ? '#8b98b5' : w.current_task ? '#ffd98a' : '#3ddc97' }} />
            <span>
              <b>{w.id}</b> · {w.owner} · {w.labels.join('、') || '無能力標籤'} · {w.status === 'left' ? '已離開' : w.current_task ? `在做 #${w.current_task}` : '閒置'} ·
              最後出現 {ago(w.seen)}
            </span>
          </li>
        ))}
      </ul>
    </aside>
  );
}
