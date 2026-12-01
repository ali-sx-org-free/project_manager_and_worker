import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { PmError, buildResume, scoped, type Engine, type Scoped, type Task, type User } from '@agent-pm/core';

/** 把協調服務暴露成 MCP 工具。Agent 只要配置一行 MCP 地址就能領任務、交付、review。
 *
 *  Worker 用：register_worker / list_ready_tasks / claim_task / heartbeat / save_checkpoint /
 *             submit_result / release_task / report_blocked
 *  PM 用：    create_project / list_projects / update_project / set_project_member /
 *             list_tasks / get_task / review_task / unblock_task
 *
 *  每個請求都帶著調用者的身分（Bearer token 對應的用戶），權限規則在 core 的 Scoped 裡。
 */

const brief = (t: Task) => ({
  id: t.id,
  project: t.project_key,
  key: t.key,
  title: t.title,
  state: t.state,
  labels: t.labels,
  deps: t.deps,
  assignee: t.assignee,
  attempt: t.attempt,
  progress: t.progress,
  branch: t.branch,
});

function buildServer(engine: Engine, api: Scoped) {
  const server = new McpServer({ name: 'agent-pm', version: '0.1.0' });

  const ok = (data: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  });
  const fail = (err: unknown) => ({
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: err instanceof PmError ? `[${err.code}] ${err.message}` : String(err),
      },
    ],
  });
  const guard = <A>(fn: (args: A) => unknown) => {
    return async (args: A) => {
      try {
        return ok(fn(args));
      } catch (err) {
        return fail(err);
      }
    };
  };

  // ───────── Worker 工具 ─────────

  server.registerTool(
    'register_worker',
    {
      description:
        '註冊（或更新）一個 Worker。labels 是這台電腦的能力標籤，例如 code、gpu、home-pc；只有標籤完全覆蓋任務要求時才能領取該任務。',
      inputSchema: {
        worker_id: z.string().describe('這個 worker 的固定 id，例如 home-pc-1'),
        name: z.string().optional().describe('顯示名稱'),
        machine: z.string().optional().describe('所在電腦，例如「家用電腦」'),
        labels: z.array(z.string()).optional().describe('能力標籤'),
        projects: z.array(z.string()).optional().describe('只為這些項目（短名）幹活；省略表示你有權參與的項目都可以'),
      },
    },
    guard(({ worker_id, ...rest }) => api.registerWorker({ id: worker_id, ...rest })),
  );

  server.registerTool(
    'list_ready_tasks',
    {
      description: '列出這個 worker 目前可以領取的任務，已按「應該先做哪個」排好：項目優先級高的在前。只包含你有權參與、能力標籤符合、並行配額還沒滿的項目裡的任務。',
      inputSchema: { worker_id: z.string() },
    },
    guard(({ worker_id }) => api.listClaimable(worker_id).map(brief)),
  );

  server.registerTool(
    'claim_task',
    {
      description:
        '原子領取一個任務並取得租約。不傳 task_id 會自動挑一個適合的。返回任務詳情（含驗收標準、之前的 review 意見）；沒有可領的任務時返回 null。領取後必須定期調用 heartbeat，否則租約過期任務會被收回。如果返回的 resume 不是 null，表示這個任務別人（或你自己）已經做了一部分：請先讀 resume 裡的 summary、next_steps，切到 branch 分支拿到已有的中間成果，從那裡接著做，不要從頭開始。',
      inputSchema: {
        worker_id: z.string(),
        task_id: z.string().optional().describe('指定要領取的任務；省略則自動挑選'),
      },
    },
    guard(({ worker_id, task_id }) => {
      const task = api.claimTask(worker_id, task_id);
      return task
        ? {
            task,
            project: (({ id, key, title, priority }) => ({ id, key, title, priority }))(engine.getProject(task.project_id)),
            git: {
              branch: task.branch,
              commit_prefix: `[${task.project_key}/${task.key}]`,
              commit_trailers: [`Project: ${task.project_key}`, `Task: ${task.id}`],
              note: '所有項目共用一個倉庫。只在 branch 這個分支上提交；每個 commit 的標題以 commit_prefix 開頭，結尾附上 commit_trailers 這兩行，這樣才能在倉庫裡分清是哪個項目的改動。',
            },
            resume: buildResume(task),
            lease_ms: engine.leaseMs,
            heartbeat_every_ms: Math.floor(engine.leaseMs / 3),
          }
        : null;
    }),
  );

  server.registerTool(
    'heartbeat',
    {
      description: '續約。執行任務期間每隔 lease 的三分之一調用一次。如果返回 lease_lost，表示任務已被收回，請立即停止。',
      inputSchema: { worker_id: z.string(), task_id: z.string() },
    },
    guard(({ worker_id, task_id }) => api.heartbeat(worker_id, task_id)),
  );

  server.registerTool(
    'save_checkpoint',
    {
      description:
        '保存檢查點（同時續約）。每完成一個有意義的小步驟就調用一次：寫清楚到目前為止完成了什麼、接下來要做什麼，代碼先 commit 並 push 到任務分支再把 commit 填上。你隨時可能斷線、被打斷或用完額度，接手的 agent 只能看到最後一個檢查點，所以要寫到「換一個人照著就能接著做」的程度。',
      inputSchema: {
        worker_id: z.string(),
        task_id: z.string(),
        summary: z.string().describe('到目前為止完成了什麼'),
        next_steps: z.string().optional().describe('接下來要做什麼，寫給接手的人看'),
        progress: z.number().min(0).max(100).optional().describe('完成百分比'),
        commit: z.string().optional().describe('已 push 到任務分支的 commit'),
        artifacts: z.array(z.string()).optional().describe('其他中間產物的鏈接或路徑'),
      },
    },
    guard(({ worker_id, task_id, ...cp }) => api.saveCheckpoint(worker_id, task_id, cp)),
  );

  server.registerTool(
    'release_task',
    {
      description:
        '主動交出任務，讓別的 worker 立刻接手（不用等租約超時）。在你無法繼續但任務本身沒有問題時使用，例如用量額度快用完、被要求停下。交出前先 save_checkpoint，note 裡寫交接說明。',
      inputSchema: {
        worker_id: z.string(),
        task_id: z.string(),
        reason: z.enum(['usage_limit', 'interrupted', 'released', 'error']).optional(),
        note: z.string().optional().describe('給接手者的交接說明'),
      },
    },
    guard(({ worker_id, task_id, reason, note }) => brief(api.releaseTask(worker_id, task_id, { reason, note }))),
  );

  server.registerTool(
    'submit_result',
    {
      description:
        '提交交付物，任務進入 in_review 等待 PM 或人類 review。優先填結構化欄位（tldr 一句話人話結論、manual_checks 需人工確認事項、highlights 3~5 條核心成果、details 技術自檢明細），讓審批人一眼做決定；研發類任務請開 PR 並填 pr_url。',
      inputSchema: {
        worker_id: z.string(),
        task_id: z.string(),
        tldr: z.string().optional().describe('一句話人話結論：做了什麼、系統目前狀態、點批准意味著什麼'),
        manual_checks: z.array(z.string()).optional().describe('需要審批人親自手動確認的事項或未覆蓋風險（沒有就省略）'),
        highlights: z.array(z.string()).optional().describe('3～5 條核心成果／主要改動（白話短句）'),
        details: z.string().optional().describe('完整技術自檢明細、雜湊、遷移號、測試輸出等備查證據（前端預設折疊）'),
        summary: z.string().optional().describe('完整 Markdown 說明（已填 tldr 時可省略，系統會自動拼出完整 summary）'),
        pr_url: z.string().optional().describe('PR 鏈接（研發類任務）'),
      },
    },
    guard(({ worker_id, task_id, tldr, manual_checks, highlights, details, summary, pr_url }) =>
      brief(api.submitResult(worker_id, task_id, { tldr, manual_checks, highlights, details, summary, pr_url })),
    ),
  );

  server.registerTool(
    'report_blocked',
    {
      description: '任務無法繼續時回報受阻（例如缺少權限、需要人類決定）。任務進入 blocked，等 PM 或人類解除。',
      inputSchema: { worker_id: z.string(), task_id: z.string(), reason: z.string() },
    },
    guard(({ worker_id, task_id, reason }) => brief(api.reportBlocked(worker_id, task_id, reason))),
  );

  // ───────── PM 工具 ─────────

  server.registerTool(
    'create_project',
    {
      description:
        'PM 專用：把人類的請求拆解成任務 DAG 並建立項目。每個任務用 key 互相引用依賴，服務端會校驗無環。沒有依賴的任務立即變成 ready。',
      inputSchema: {
        title: z.string(),
        key: z
          .string()
          .optional()
          .describe('項目短名，小寫字母、數字、連字號，例如 site。所有項目共用一個倉庫，分支名 project/<短名>/… 和 commit 標記都用它'),
        priority: z.number().int().min(1).max(5).optional().describe('優先級 1 到 5，越大越優先，預設 3'),
        max_parallel: z.number().int().min(0).nullable().optional().describe('並行配額：同時最多幾個任務在執行；省略或 null 不限'),
        members: z
          .array(z.object({ user_id: z.string(), role: z.enum(['manager', 'contributor', 'viewer']) }))
          .optional()
          .describe('項目成員。不是成員的人看不到這個項目'),
        description: z.string().optional(),
        kind: z.enum(['dev', 'chore']).optional().describe('dev=研發項目，chore=日常雜事'),
        tasks: z
          .array(
            z.object({
              key: z.string().describe('項目內唯一的短名'),
              title: z.string(),
              description: z.string().optional(),
              acceptance: z.string().optional().describe('驗收標準，review 時以此為準'),
              labels: z.array(z.string()).optional().describe('執行這個任務需要的能力標籤'),
              deps: z.array(z.string()).optional().describe('依賴的任務 key'),
            }),
          )
          .min(1),
      },
    },
    guard((input) => {
      const { project, tasks } = api.createProject(input);
      return { project, tasks: tasks.map(brief) };
    }),
  );

  server.registerTool(
    'list_projects',
    {
      description:
        '列出你看得到的項目：短名、優先級、並行配額、現在有幾個任務在執行、各狀態的任務數、成員、你在裡面的角色。PM 用它決定資源怎麼分。',
      inputSchema: {},
    },
    guard(() => {
      const snap = api.snapshot();
      return snap.projects.map((p) => {
        const tasks = snap.tasks.filter((t) => t.project_id === p.id);
        const count: Record<string, number> = {};
        for (const t of tasks) count[t.state] = (count[t.state] ?? 0) + 1;
        return {
          id: p.id,
          key: p.key,
          title: p.title,
          status: p.status,
          priority: p.priority,
          max_parallel: p.max_parallel,
          running: count.claimed ?? 0,
          tasks: count,
          my_role: engine.roleOf(api.actor, p.id),
          members: snap.members.filter((m) => m.project_id === p.id).map((m) => ({ user_id: m.user_id, role: m.role })),
        };
      });
    }),
  );

  server.registerTool(
    'update_project',
    {
      description:
        'PM 專用：調整項目的優先級和並行配額，立刻生效。優先級決定 worker 先領哪個項目的任務；並行配額限制一個項目同時佔用幾個 worker，設成 0 等於暫停派工（正在做的不會被打斷）。',
      inputSchema: {
        project: z.string().describe('項目 id 或短名'),
        priority: z.number().int().min(1).max(5).optional(),
        max_parallel: z.number().int().min(0).nullable().optional().describe('null 表示不限'),
      },
    },
    guard(({ project, priority, max_parallel }) => api.updateProject(project, { priority, max_parallel })),
  );

  server.registerTool(
    'set_project_member',
    {
      description:
        'PM 專用：設定項目成員的角色，role 傳 null 則移出。manager 可以 review 和改設定，contributor 的 worker 可以領這個項目的任務，viewer 只能看。不是成員的人看不到這個項目。',
      inputSchema: {
        project: z.string().describe('項目 id 或短名'),
        user_id: z.string(),
        role: z.enum(['manager', 'contributor', 'viewer']).nullable(),
      },
    },
    guard(({ project, user_id, role }) => api.setMember(project, user_id, role)),
  );

  server.registerTool(
    'list_tasks',
    {
      description: '列出任務，可按項目或狀態過濾。PM 用它找出 in_review、blocked 的任務。',
      inputSchema: {
        project_id: z.string().optional(),
        state: z
          .enum(['pending', 'ready', 'claimed', 'in_review', 'changes_requested', 'blocked', 'done'])
          .optional(),
      },
    },
    guard(({ project_id, state }) => {
      const snap = api.snapshot();
      return {
        projects: snap.projects,
        tasks: snap.tasks
          .filter((t) => (!project_id || t.project_id === project_id) && (!state || t.state === state))
          .map(brief),
      };
    }),
  );

  server.registerTool(
    'get_task',
    {
      description: '查看任務完整內容：描述、驗收標準、交付結果、PR 鏈接、review 歷史。',
      inputSchema: { task_id: z.string() },
    },
    guard(({ task_id }) => api.getTask(task_id)),
  );

  server.registerTool(
    'review_task',
    {
      description:
        'PM 專用：review 一個 in_review 的任務。approve 後任務 done 並解鎖下游；reject 則變成 changes_requested，worker 會帶著 comment 重新領取。',
      inputSchema: {
        task_id: z.string(),
        decision: z.enum(['approve', 'reject']),
        comment: z.string().optional(),
        reviewer: z.string().optional().describe('預設 PM'),
      },
    },
    guard(({ task_id, decision, comment, reviewer }) =>
      brief(api.review(task_id, { decision, comment, reviewer: reviewer ?? 'PM' })),
    ),
  );

  server.registerTool(
    'unblock_task',
    {
      description: 'PM 專用：阻塞原因解決後，把 blocked 的任務放回任務池。',
      inputSchema: { task_id: z.string(), by: z.string().optional() },
    },
    guard(({ task_id, by }) => brief(api.unblock(task_id, by ?? 'PM'))),
  );

  return server;
}

/** 無狀態 Streamable HTTP：每個請求建一個 server + transport，不需要會話保持，方便放在反向代理後面。 */
export function mcpHandler(engine: Engine, actorOf: (req: Request) => User) {
  return async (req: Request, res: Response) => {
    const server = buildServer(engine, scoped(engine, actorOf(req)));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
    } catch (err) {
      console.error('[mcp] 處理請求失敗', err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  };
}
