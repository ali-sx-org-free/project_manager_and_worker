import { useMemo } from 'react';
import { create } from 'zustand';
import type { Me, Member, PmEvent, Project, ProjectRole, Snapshot, Task, TaskState, User, Worker } from '@agent-pm/core';

/** 只給動畫用的瞬時狀態，放在 React 之外，由 useFrame 每幀讀取 */
export const fx = {
  /** `${from}->${to}` → 光流開始時間（performance.now） */
  pulses: new Map<string, number>(),
  /** worker id → 最近一次心跳時間 */
  heartbeats: new Map<string, number>(),
  /** task id → 這個任務剛發生變化的時間：節點閃一下，回放時一眼看出這一步改了誰 */
  flashes: new Map<string, number>(),
};

/** 回放第 idx 條（從 1 算）事件時，這個任務在事件之前的樣子；找不到就是 null（事件之前還不存在） */
export function taskBefore(events: PmEvent[], idx: number, taskId: string): Task | null {
  for (let i = idx - 2; i >= 0; i--) {
    const e = events[i];
    if (e.task?.id === taskId) return e.task;
    const t = e.tasks?.find((x) => x.id === taskId);
    if (t) return t;
  }
  return null;
}

export type Mode = 'connecting' | 'live' | 'demo' | 'denied';

/** 連的是本機管理端（npm run console）時，它額外推送的 hub 狀態 */
export interface HubInfo {
  name: string;
  url: string;
  me: string;
  admin: boolean;
  private: boolean | null;
  lease_minutes: number;
  poll_ms: number;
  last_sync: number | null;
  syncing: boolean;
  error: string | null;
  rate: { limit: number; remaining: number; reset: number } | null;
  requests: { total: number; not_modified: number };
  locks: { task: number; title: string | null; worker: string; owner: string; attempt: number; status: string; alive: boolean; expires_at: number | null; task_open: boolean }[];
  roster: { id: string; owner: string; labels: string[]; status: string; current_task: number | null; seen: number; machine: string }[];
  counts: { projects: number; tasks: number; comments: number };
}

export interface World {
  projects: Record<string, Project>;
  tasks: Record<string, Task>;
  workers: Record<string, Worker>;
}

interface State extends World {
  mode: Mode;
  /** 我是誰（或正以誰的視角檢視）。看得到哪些項目、能不能 review 都由它決定 */
  me: Me | null;
  users: Record<string, User>;
  /** 完整的用戶名單（以自己的身分看到的），給「檢視身分」選單用；換成別人的視角後 users 會被過濾，這份不變 */
  roster: User[];
  members: Member[];
  events: PmEvent[];
  selected: string | null;
  view: '3d' | 'list';
  /** 'all' 或某個項目 id */
  focus: string;
  /** 隱藏已交付項目（至少存在進行中項目時生效） */
  hideDelivered: boolean;
  /** 點擊底部圖例按任務狀態高亮篩選 */
  stateFilter: TaskState | null;
  /** 右側工作台總覽面板開關 */
  overviewOpen: boolean;
  /** 任務側欄寬屏閱讀開關 */
  sideWide: boolean;
  /** 回放：只看前 N 個事件時的世界；null 表示實時 */
  replayIdx: number | null;
  /** GitHub hub 的狀態（只有連本機管理端時才有） */
  hub: HubInfo | null;
  hubOpen: boolean;
  hello(snapshot: Snapshot, events: PmEvent[]): void;
  apply(event: PmEvent): void;
  set(patch: Partial<State>): void;
}

function applyTo(world: World, e: PmEvent) {
  if (e.project) {
    if (e.project.status === 'archived') {
      delete world.projects[e.project.id];
      for (const t of Object.values(world.tasks)) if (t.project_id === e.project.id) delete world.tasks[t.id];
    } else world.projects[e.project.id] = e.project;
  }
  for (const t of e.tasks ?? []) world.tasks[t.id] = t;
  if (e.task && world.projects[e.task.project_id]) world.tasks[e.task.id] = e.task;
  if (e.worker) world.workers[e.worker.id] = e.worker;
}

const MAX_EVENTS = 3000;

export const useStore = create<State>((set, get) => ({
  mode: 'connecting',
  me: null,
  users: {},
  roster: [],
  members: [],
  projects: {},
  tasks: {},
  workers: {},
  events: [],
  selected: null,
  view: '3d',
  focus: 'all',
  hideDelivered: true,
  stateFilter: null,
  overviewOpen: true,
  sideWide: false,
  replayIdx: null,
  hub: null,
  hubOpen: false,

  hello(snapshot, events) {
    const by = <T extends { id: string }>(arr: T[]) => Object.fromEntries(arr.map((x) => [x.id, x]));
    set({
      projects: by(snapshot.projects),
      tasks: by(snapshot.tasks),
      workers: by(snapshot.workers),
      users: by(snapshot.users ?? []),
      members: snapshot.members ?? [],
      events: events.filter((e) => e.id > 0),
      replayIdx: null,
      focus: get().focus !== 'all' && !snapshot.projects.some((p) => p.id === get().focus) ? 'all' : get().focus,
      selected: get().selected && snapshot.tasks.some((t) => t.id === get().selected) ? get().selected : null,
    });
  },

  apply(e) {
    if (e.type === 'heartbeat') {
      if (e.worker_id) fx.heartbeats.set(e.worker_id, performance.now());
      // 心跳只續約：更新租約到期時間，讓側欄的倒數跳回去
      const cur = e.task && get().tasks[e.task.id];
      if (cur && e.task) set({ tasks: { ...get().tasks, [cur.id]: { ...cur, lease_expires_at: e.task.lease_expires_at } } });
      return;
    }
    const s = get();
    const world: World = { projects: { ...s.projects }, tasks: { ...s.tasks }, workers: { ...s.workers } };
    applyTo(world, e);

    if (e.id > 0 && e.task_id) fx.flashes.set(e.task_id, performance.now());
    if (e.type === 'review_approved' && e.task_id) {
      // 完成時沿連線向下游放一道光
      const now = performance.now();
      for (const t of Object.values(world.tasks)) {
        if (t.deps.includes(e.task_id)) fx.pulses.set(`${e.task_id}->${t.id}`, now);
      }
    }
    let events = s.events;
    let replayIdx = s.replayIdx;
    if (e.id > 0) {
      events = [...events, e];
      if (events.length > MAX_EVENTS) {
        const drop = events.length - MAX_EVENTS;
        events = events.slice(drop);
        if (replayIdx !== null) replayIdx = Math.max(0, replayIdx - drop);
      }
    }
    const focus = s.focus !== 'all' && !world.projects[s.focus] ? 'all' : s.focus;
    // 成員變更：整組替換這個項目的成員
    const members =
      e.members && e.project_id ? [...s.members.filter((m) => m.project_id !== e.project_id), ...e.members] : s.members;
    set({ ...world, events, replayIdx, focus, members });
  },

  set: (patch) => set(patch),
}));

/** 目前應該顯示的世界：實時狀態，或回放到某個事件時的狀態 */
export function useWorld(): World {
  const projects = useStore((s) => s.projects);
  const tasks = useStore((s) => s.tasks);
  const workers = useStore((s) => s.workers);
  const events = useStore((s) => s.events);
  const replayIdx = useStore((s) => s.replayIdx);
  return useMemo(() => {
    if (replayIdx === null) return { projects, tasks, workers };
    const world: World = { projects: {}, tasks: {}, workers: {} };
    for (let i = 0; i < replayIdx && i < events.length; i++) applyTo(world, events[i]);
    // 回放窗口之前就註冊的 worker 補上，當作閒置
    for (const w of Object.values(workers)) {
      if (!world.workers[w.id]) world.workers[w.id] = { ...w, current_task: null };
    }
    return world;
  }, [projects, tasks, workers, events, replayIdx]);
}

/** 進行中的項目排最前（3D 裡最靠近鏡頭），同狀態按優先級高、創建時間新排序 */
export const sortedProjects = (w: World) =>
  Object.values(w.projects).sort((a, b) => {
    const aDel = a.status === 'delivered' ? 1 : 0;
    const bDel = b.status === 'delivered' ? 1 : 0;
    return aDel - bDel || b.priority - a.priority || b.created_at - a.created_at || a.id.localeCompare(b.id);
  });

/** 當前視圖可見的項目：當開啟「隱藏已交付」且存在進行中項目時，隱藏已交付項目（除非正聚焦它） */
export const visibleProjects = (w: World, hideDelivered: boolean, focus: string) => {
  const all = sortedProjects(w);
  const hasActive = all.some((p) => p.status !== 'delivered');
  if (!hideDelivered || !hasActive) return all;
  return all.filter((p) => p.status !== 'delivered' || p.id === focus);
};

/** 待 review 的任務，先交付的排前面（先來先審） */
export const reviewQueue = (w: World): Task[] =>
  Object.values(w.tasks)
    .filter((t) => t.state === 'in_review')
    .sort((a, b) => (a.result?.submitted_at ?? a.updated_at) - (b.result?.submitted_at ?? b.updated_at) || a.id.localeCompare(b.id));

/** worker 的固定顏色序號：按註冊先後排，3D 場景、側欄、列表和工作台都用同一個，顏色才對得上 */
export const workerOrder = (w: World): string[] =>
  Object.values(w.workers)
    .sort((a, b) => a.registered_at - b.registered_at || a.id.localeCompare(b.id))
    .map((x) => x.id);

/** 我在這個項目裡的角色。管理員一律是負責人 */
export function useRole(projectId: string | undefined): ProjectRole | null {
  const me = useStore((s) => s.me);
  const members = useStore((s) => s.members);
  if (!projectId) return null;
  if (!me || me.user.admin) return 'manager';
  return members.find((m) => m.project_id === projectId && m.user_id === me.user.id)?.role ?? null;
}
