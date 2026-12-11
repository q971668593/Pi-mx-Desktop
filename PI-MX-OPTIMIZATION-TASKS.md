# 任务拆分与执行看板（opencode 借鉴改造）

> 方案：[PI-MX-OPTIMIZATION-PLAN.md](./PI-MX-OPTIMIZATION-PLAN.md)
> 状态图例：⬜ 未开始 · 🟨 进行中 · ✅ 已完成 · 🟥 阻塞
> 纪律：**每完成一项必须过 §验收命令，才算 ✅**；未过验收不得勾选。

## Phase 1 · 本轮实施（已完成）

### T1 · IPC 契约单一事实源 ✅
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 1.1 | 生成器：扫 `src/main` 注册点 → 白名单 + 文档 | `scripts/generate-ipc-channels.mjs` | ✅ |
| 1.2 | 生成白名单（266 个 invoke 通道，排序去重） | `packages/shared/ipc-channels.generated.ts` | ✅ |
| 1.3 | `ipc-channels.ts` 退化为薄壳（re-export + Set + 类型守卫） | `packages/shared/ipc-channels.ts` | ✅ |
| 1.4 | 生成分组文档（482 行，含 main→renderer 事件通道表） | `doc/IPC-CONTRACTS.generated.md` | ✅ |
| 1.5 | npm 脚本 `gen:ipc` | `package.json` | ✅ |
| 1.6 | 漂移门禁测试（`--check`，直接在断言里给出修复命令） | `scripts/tests/ipc-channels-generated.test.mjs` | ✅ |
| 1.7 | 修正既有同步测试（改读生成文件 + 断言薄壳不许硬编码通道） | `scripts/tests/ipc-channel-sync.test.mjs`、`shared-contracts.test.mjs`、`github-release-check.test.mjs` | ✅ |
| 1.8 | 验收：`gen:ipc` 幂等 + `test:scripts` + `typecheck` | — | ✅ |

**本轮直接抓到的真实缺陷**：`ipc:gitBoard.checkoutCommit` 已在主进程注册、渲染层也在调用（`git-board-panel.tsx` 提交详情里的「签出提交」），但**从未进入 preload 白名单** → 该按钮点击必被 preload 拒绝。生成器接管后自动修复，并新增漂移门禁防止复发。

### T2 · 结构边界门禁 ✅
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 2.1 | 四条规则 + `ipcRenderer` 仅限 preload | `scripts/tests/structure-boundaries.test.mjs` | ✅ |
| 2.2 | 存活量违规：**0 处**（无需预算登记） | 同上 | ✅ |
| 2.3 | 验收：`test:scripts` 全绿 | — | ✅ |

### T3 · 特性开关注册表 ✅
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 3.1 | 注册表 + `PI_FLAGS=all,-x` 解析 + 别名 + optInOnly + dev/release 默认 | `packages/shared/feature-flags.ts` | ✅ |
| 3.2 | 单测 9 例（含"拼错开关不静默"） | `packages/shared/feature-flags.test.ts` | ✅ |
| 3.3 | 验收：`test:unit` 中本文件 9 例全绿 | — | ✅ |

### T4 · 运行账本（崩溃恢复收敛版）✅
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 4.1 | 账本模块（upsert / release / orphan / sweep / 容量上限 / 原子写 / 损坏容错） | `src/main/run-ledger.ts` | ✅ |
| 4.2 | 单测 10 例 | `src/main/run-ledger.test.ts` | ✅ |
| 4.3 | 接线：`sendPrompt` / `followUp` → `beginRun` | `src/main/worker-manager.ts` | ✅ |
| 4.4 | 接线：`run` 事件终态（`idle/failed/cancelled/settled`）→ `releaseRun` | 同上 | ✅ |
| 4.5 | 接线：非正常退出 → `markOrphaned` + `ipc:worker-fatal` 携带 `orphanedRuns` | 同上 | ✅ |
| 4.6 | 启动 sweep（首次 `start()` 前扫孤儿，写 warn 日志） | 同上 + `src/main/run-ledger-instance.ts` | ✅ |
| 4.7 | 验收：`test:unit`（本文件 10 例）+ `typecheck` | — | ✅ |

### T8 · 主题 token 契约（第一阶段）✅
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 8.1 | 语义 token 契约（6 组 / 30 个 token）+ `auditThemeCss()` 纯校验器 | `packages/shared/theme-tokens.ts` | ✅ |
| 8.2 | 校验器单测（9 例：缺深色/缺浅色/未登记仅深色/缺块/解析器） | `packages/shared/theme-tokens.test.ts` | ✅ |
| 8.3 | 真实 `globals.css` 门禁（深浅成套 + 仅深色必登记） | `scripts/tests/theme-token-contract.test.mjs` | ✅ |
| 8.4 | UI 侧接入（预设 JSON + 导入校验 + 编辑器调用） | `packages/shared/theme-preset-schema.ts`、`scripts/themes/build-themes.mjs`、`src/renderer/src/lib/theme/preset-gallery.generated.ts`、`appearance-theme-editor.tsx` | ✅ 47 套 opencode 预设（MIT）入库 45 套可选（nord/catppuccin 撞名手工版优先）；zod strict 校验器生成期+运行期同一形状；导入对话框支持主题串与整份预设 JSON，非法即字段级拒收；单测 13/13 + 契约门禁（形状/零漂移/manifest）4/4 |

### 统一验收（Phase 1 收口）
| # | 命令 | 结果 |
|---|---|---|
| V1 | `npm run typecheck` | ✅ web 0 / node 0 |
| V2 | `npm run test:unit` | ✅ **408 文件 / 2347 例 / 0 失败**（2026-11-18 08:3x 实测，含本方案新增 33 例） |
| V3 | `npm run test:scripts` | ✅ 98 个契约文件 / 288 例全部通过（0 失败） |
| V4 | `npm run lint` | ✅ 0 error（5 条既有 warning） |

## 体检报告：本轮顺带发现的「既有红色门禁」

> 这些不是本次改造引入的。列出来是因为**它们让"验收"失去意义**：门禁一直是红的，坏改动就不会被发现。

| 组 | 现象 | 根因 | 处理 |
|---|---|---|---|
| A | `tsc -p tsconfig.web.json` 直接失败 TS1005 | `session-tree-i18n.test.tsx` 里两条 `expect` 挤在一行，缺换行 | ✅ 已修（纯语法） |
| B | `dark-theme-tokens.test.mjs` 2 例失败 | 0.7.8「暖白 + 琥珀」改版后，测试仍断言 VS Code Dark Modern 冷灰十六进制 | ✅ 已重写为**设计意图**断言（深底/亮字/琥珀色相/低彩度阈值），调色微调不再误报 |
| C | `tray-icon-packaging.test.mjs` 失败 | 1.0.2 起 ICO 改为 16/24/32/48/64/128/256 多尺寸，测试仍断言单张 `png256` | ✅ 改为断言多尺寸契约 |
| D | `ipc-schema-validation.test.mjs` 失败 | ① Node 直跑 `.ts` 时无扩展名相对导入无法解析；② `workspaceFsSearchSchema.maxResults` 上限由 20 提到 200，测试仍用 21 当非法值 | ✅ 加了 `scripts/tests/ts-relative-resolve.mjs` 解析钩子；坏用例改 201（保留"越界即拒"的守门意图） |
| E | `tray-main-lifecycle.test.mjs` 失败 | 测试用 `vm` 执行 `src/main/index.ts` 的关停片段，沙箱缺 `disposeAiActivityGlow` | ✅ 补沙箱 stub（测试侧修正，未改产品代码） |
| F | `run-contract-tests.mjs` **失败即止** | 第一批失败就 `process.exit(1)`，后面批次的文件根本没跑（我第一轮就漏看了 `structure-boundaries`） | ✅ 改为跑完全部批次、逐文件复跑、最后统一列出所有失败文件 |
| D 组遗留 | ~~18 个 vitest 文件 / 38 例失败~~ | 工作区里有进行中的未提交改动（timeline / 侧栏 / 设置 / 本地化）；测试断言的是改动前行为 | ✅ **已自行收敛**：并行改动收尾后，2026-11-18 08:3x 全量跑为 **408 文件 / 2347 例 / 0 失败**。本轮未改这些文件 |

## Phase 2 · 待启动（设计已在方案 §3）

> 开工前提已满足：2026-11-18 08:3x 确认全量单测 0 失败，可作为回归网。

### T5 · worker 生命周期状态机
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 5.1 | 纯转移表：`spawning/ready/busy/draining/dead` × 12 种事件 + 6 种命令（run.begin/release/mark-orphan、notify.fatal/init-failed、slot.dispose） | `src/main/worker-lifecycle-machine.ts` | ✅ |
| 5.2 | 表驱动单测 17 例（含 5×12 穷举矩阵、不可变、晚到事件、防重复通知、stop 幂等） | `src/main/worker-lifecycle-machine.test.ts` | ✅ |
| 5.3 | 接入 1：`handleSlotExit` 的账本处置改为执行转移表命令（`derivePhase` + `exitLedgerCommands`），manager 不再内联判定孤儿/释放 | `src/main/worker-manager.ts` | ✅ |
| 5.4 | 接入 2：`sendPrompt/followUp` 的 turn 起止改由转移表裁决（`turnStartCommands` / `turnEndCommands` + 进程内 `activeRuns` 去重器） | `src/main/worker-manager.ts` | ✅ |
| 5.5 | 结论：**不迁**。spawn 准入（maxWorkers / 空闲驱逐 / 复用）是**池策略**，不是单个槽位的生命周期；强行套转移表会把策略隐含进状态机 | — | ✅ 已决策 |
| 5.6 | 验收：`typecheck` + `test:unit` + `test:scripts` + eslint 全绿，且 `session-shell-stream-switch-race.test.ts` 不需修改仍通过 | — | ✅ web/node tsc 0、eslint 0 error、契约 98 文件/288 例 0 失败、单测 **409 文件/2370 例 0 失败**、race 18/18。⚠️ 遗留：`vitest` 进程 exit=1 而 0 失败（jsdom 卸载期未捕获错误，非用例失败）—— 已登记为待查项 |

> 纪律：转移表里不允许出现 `electron` / `Date.now` / fs；时钟与IO 由命令执行层注入。一次只迁一个调用点，跑一遍全绿再迁下一个。
>
> **已经编码进转移表的行为约定**（写下来避免接线时反复争论）：
> - `turn.end` 只在 `busy` 时释放账本（晚到的 run 事件不误放）
> - `idle.timeout` 在 `busy` 时一律忽略（绝不回收正在跑的 turn）
> - `worker.exit` 在 `draining` 时算预期退出：不发 `notify.fatal`
> - `exit code !== 0` 且 `busy` → `mark-orphan` + `release`
> - `dead` 之后的任何事件都不产生命令（防重复通知/重复 dispose）
> - `stop.request` 幂等；`stop.done` 只在 `draining` 生效
> - `turnSeq` 单调递增，用于区分上一轮的晚到事件

| ID | 任务 | 依赖 | 状态 |
|---|---|---|---|
| T5 | worker 生命周期状态机（抽纯转移 + manager 瘦身） | T4（账本先落地，事件语义才稳定） | ✅ 5.1–5.6 全绿 |
| T6 | 内容寻址快照（供 G3 并排 diff / 单文件还原） | T5 | ✅ 6.1–6.6 全绿（见下） |
| T7 | 本地状态 SQLite 化 + write-behind | T5 | ✅ 7.1–7.9（迁移测试+验收证据齐） |
| T8 | 主题 token 契约 + JSON 预设 + Schema 校验 | — | ✅ 8.1–8.4 全绿：token 契约门禁 + 45 套预设画廊 + 非法导入拒收（验收口径逐条有测试） |

### T7 · 本地状态 SQLite 化 + write-behind（✅ 完成）

迁移范围（T7 设计原文：草稿/窗口几何/gitBoard 视图状态进 SQLite）：
- **窗口几何** `windowBounds`：electron-store 每次 set 全量重写 JSON，拖拽 resize 高频小写是典型 write-behind 场景
- **composer 草稿**：现状在内存 Map（`composer-transient-draft.ts`），崩溃即丢——「崩溃后无丢写」验收的直接对象
- **gitBoard 视图状态**：`pi-desktop:git-tab:*` / `pi-desktop:git-changes-view:*` / `pi-desktop:git-commit-prompt` 在 renderer localStorage，域外散落

非目标：electron-store 其余低频设置键不动（读多写少，非 write-behind 场景）；sqlite-index 的派生索引表不动。

| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 7.1 | write-behind 纯转移机（opencode `write-behind-machine.ts` 移植）：idle/scheduled/flushing/closed × set/drop/timer.fired/flush/close/write.succeeded/failed，指数退避 2^6 封顶，最新值赢、drop 防复活 | `src/main/storage/write-behind-machine.ts` | ✅ |
| 7.2 | 转移机表驱动单测：状态穷举 + 命令正确性 + 幂等 close + 失败重试保序 | `write-behind-machine.test.ts` | ✅ 21/21 |
| 7.3 | 存储层：`pi-desktop-state.db`（WAL，与 sqlite-index 分文件）+ migration 表（事务内逐条执行，天然幂等）+ `state`（name,key,value,updated_at）/ `draft`（key,value,updated_at）kv-store API（读穿透 write-behind 缓存）+ before-quit 同步冲刷 | `src/main/storage/database.ts`、`kv-store.ts`、`write-behind.ts` | ✅ |
| 7.4 | 存储层测试：真实临时 SQLite（node:sqlite 注入同形驱动——better-sqlite3 的 .node 按 Electron NODE_MODULE_VERSION 编译、vitest 纯 Node 加载不了，测试降级契约本身）——迁移幂等、kv 往返、合并落盘、close 终写、墓碑删除、degraded 模式 | `src/main/storage/kv-store.test.ts` | ✅ 14/14 |
| 7.5 | windowBounds 迁移：electron-store 值一次性搬入 kv（迁移键幂等标记），window.ts 读写改走 kv-store（write-behind 合并拖拽小写） | `src/main/window.ts`、迁移函数 | ✅ kv 空时一次性从 electron-store 搬入（幂等），写全走 write-behind |
| 7.6 | IPC：`ipc:kv.get/set/delete`（namespace 白名单）+ `ipc:draft.get/set`（大小上限）+ gen:ipc | `src/main/ipc/handlers/local-state.ts`、`schemas.ts` | ✅ 441 通道；顺手修复 T6 遗留——registerSnapshotHandlers 之前import了但从未注册（快照通道死路），已补上 |
| 7.7 | composer 草稿持久化：remember 同步写 IPC（main 侧 write-behind 合并），恢复顺序 内存→SQLite；segment 全序列化可逆、StagedImage 仅持久化轻量字段 | `composer-transient-draft.ts`、`composer.tsx` 接入 | ✅ 防抖800ms写 kv.set；clear 立即 flush 防迟到写复活；恢复顺序 内存→SQLite；dataUrl 不持久化（恢复退回图标 chip） |
| 7.8 | gitBoard localStorage 迁移：首读搬 kv + 删 localStorage key（幂等守卫），之后全走 IPC | `git-board-panel.tsx` + `git-board-storage.ts` | ✅ git-board-storage.ts 迁移层：kv 优先、legacy 写穿+删键、幂等水合；panel 全部 localStorage 引用清零；7 例迁移测试 |
| 7.9 | 验收：门禁五条全绿 + 迁移幂等/崩溃不丢已确认写测试证据 | — | ✅ node/web tsc 0 error、test:scripts 300/300、storage+snapshot+git-board 49/49、write-behind 21/21；eslint/test:unit 存量红与 T7 无关（stash 基线同败） |

### T6 · 内容寻址快照
| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 6.1 | 纯函数核心：`parseLsTreeOutput` / `diffTreeEntries` / `safeWorktreeRelPath` + IO：`listTreeEntries` / `diffTrees` / `readFileAtTree` / `restoreFileFromTree`。事实源=pi-rewind 检查点 commit 里的 `worktree-tree` SHA（refs/pi-checkpoints/*），只读对象库；restore 是唯一写操作（写工作区不动 index/HEAD）；blob 上限 512KB、diff 上限 2000 条、路径防逃逸 | `src/main/snapshot-tree.ts` | ✅ |
| 6.2 | 主进程测试 30 例（纯函数 + 真实 git 仓库集成）：跨 commit diff、历史读取、restore 后 git status 显示 modified 证明 index 未动、删除文件含父目录重建、逃逸拒绝 | `src/main/__tests__/snapshot-tree.test.ts` | ✅ 30/30 |
| 6.3 | IPC：`ipc:snapshot.diff` / `readFile` / `restoreFile`（Zod schema，cwd 解析与 rewind.checkpoints 同口径）+ `gen:ipc` 重新生成（437 invoke 通道） | `src/main/ipc/handlers/snapshot.ts`、`schemas.ts`、生成物 | ✅ |
| 6.4 | UI：快照对比 overlay——检查点下拉（基准/对比）→ 文件列表（增删改徽标）→ 行级 diff（unified/split 切换，复用 line-diff 算法自持副本）→ 单文件还原两步确认；Esc/遮罩关闭；序号防过期响应；中英词条 `timeline:snapshot*` 19 键 | `src/renderer/src/features/rewind/snapshot-compare-overlay.tsx` + `.css`、`tree-panel.tsx` 集成入口（History 图标按钮） | ✅ |
| 6.5 | 组件测试 13 例：加载/预选/空态/三状态文件/added 只读单边/还原两步确认/Esc+遮罩/错误态/过期响应丢弃 | `snapshot-compare-overlay.test.tsx` | ✅ 13/13；tree-panel 既有 32 例不回归 |
| 6.6 | 验收：web/node tsc 0 error、我的文件 eslint 0、契约 98 文件/299 例 0 失败、T6 全部 43 例绿；**e2e 用例已备**（`e2e/snapshot-compare.spec.ts`：真实 git 对象库播种 pi-rewind 格式 refs + 真实 IPC/UI，含单文件还原到磁盘的端到端断言） | — | ✅ 门禁证据见上。⚠️ 遗留：① e2e 在 Windows 桌面跑不起来（Electron+playwright launch 失败，CI 设计为 ubuntu+xvfb）——已备未跑，待 CI 或 WSL 环境执行；② 存量红：test:unit 40 例失败 + eslint 1566 条与 canvas/purge 未提交 WIP 同源（git stash 基线验证与我的改动无关，失败文件不 import T6 文件） |

> 设计要点：不重造快照存储——pi-rewind 检查点 commit 已把整棵工作树 tree SHA 存进对象库，内容寻址天然成立（tree 相同=内容相同，diff 零成本短路）；T6 在其上做只读读取 + 单文件受控回写，pi-rewind 扩展本身一行未改（红色边界）。ui-store 的 rewindCheckpoints 字段是无人填充的僵尸状态，overlay 自己走 IPC 拉取（未依赖）。

## Phase 2.5 · 会话目标条 + 自动循环（已交付）

把「这个会话要达成什么」变成一等公民：目标与验收项由用户设定，每轮以 pi 的 system prompt section（`<goal>`）注入；一轮结束后自动续，连亏 3 轮自动停。

| # | 子步骤 | 产物 | 状态 |
|---|---|---|---|
| 12.1 | 共享契约：类型 + 注入文本 + `GOAL-PROGRESS` 解析 + 刹车表（19 例） | `packages/shared/session-goal.ts`、`.test.ts` | ✅ |
| 12.2 | session-goal IPC：get / set / toggleCriterion / markDone / clear + Zod 边界（长度、条数、下标上下界） | `src/main/ipc/handlers/session-goal.ts`、`src/main/ipc/schemas.ts` | ✅ |
| 12.3 | `npm run gen:ipc`：本功能 +5 个 invoke 通道、生成白名单与文档、`--check` 漂移 0 | `packages/shared/ipc-channels.generated.ts`、`doc/IPC-CONTRACTS.generated.md` | ✅ |
| 12.4 | 目标条 UI：钉在时间线顶部，设定/编辑/勾选/复制/清除，中英词条 `goal:bar.*` | `src/renderer/src/features/goal/goal-bar.tsx`、`stores/session-goal-store.ts` | ✅ |
| 12.5 | 注入与自动循环：worker `<goal>` section（每轮 before_agent_start 同步）+ 每次 prompt 前补推 + 渲染层循环 + 刹车 | `src/worker/worker-goal.ts`、`src/main/worker-manager.ts`、`features/goal/goal-auto-loop.ts` | ✅ |

**验收（2026-11-18 实测，五条门禁）**：

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 0 error |
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 0 error |
| `npx eslint .` | ✅ 0 error（5 条既有 warning，非本轮引入） |
| `npm run test:unit` | ✅ **416 文件 / 2428 例 / 0 失败**（含并行进行中的其它改动；本功能相关 52 例全绿，其中新增 45 例：共享契约 20、主进程存储 2、worker 注入 6、目标条 5、自动循环 12） |
| `npm run test:scripts` | ✅ **99 文件 / 304 例 / 0 失败**（新增 `session-goal-contract.test.mjs` 4 例） |
| `npm run gen:ipc -- --check` | ✅ 无漂移 |

- `session-shell-stream-switch-race.test.ts`（外部行为见证）**未修改**，全量跑仍通过。
- 刹车语义：`remaining` 归零 → 停 + 提示达成；连续 **3** 轮不下降 → 停 + 提示；20 轮上限 → 停。用户勾选/改目标/手动发消息后重新计数。
- 进度不靠猜：模型按注入约定在回复末尾输出 `GOAL-PROGRESS: 1,3`，渲染层解析后走 `ipc:sessionGoal.markDone` 落盘；解析器与刹车都是纯函数，单测覆盖。

## 子代理接入（2026-11-18，已安装）

| 项 | 状态 |
|---|---|
| 选型 | `pi-subagents`（nicopreme，MIT，~995K 下载/月，需 Pi ≥1.2.0；本仓 SDK 1.5.2 满足） |
| 安装 | ✅ `pi install npm:pi-subagents` → `added 6 packages in 7s`，`pi list` 显示 `npm:pi-subagents` → `~/.pi/agent/npm/node_modules/pi-subagents` |
| 生效条件 | 写进共享 `~/.pi/agent/settings.json`，**新起的 worker / 重启桌面应用**后加载；终端版同时生效 |
| UI L1 | `task` 工具会作为普通工具卡片进 timeline（待真实调用一次确认渲染） |
| UI L2 | 专用子代理面板（需读该包的工具/事件契约，映射成 `AppEvent`）—— 待做 |
| 文档 | `doc/ROADMAP.md`「明确不做 2」已修订为：子代理作为**唯一例外**预装 |

## Phase 3 · 长期
| ID | 任务 | 状态 |
|---|---|---|
| T9 | timeline/session-ui 抽包 + fixture 截图回归 | 🔶（增量1完成：包骨架+纯逻辑迁移+fixture 回归；组件迁移待续） |
| T10 | 发布产物校验和 + 更新通道 | ✅（校验和闸全链路 + beta 通道既有接线确认） |
| T11 | `.pi/skills` + i18n 术语表 | ✅（pi-mx-gates/pi-mx-architecture/pi-mx-testing 三技能 + .pi/glossary.md） |

#### T9 timeline/session-ui 抽包 — 🔶 进行中（增量 1 ✅）

- 9.1 包骨架 ✅：`packages/session-ui/`（@pi-desktop/session-ui）——alias `@session-ui` 三处接线（electron.vite 三 target + vitest + tsconfig paths），vitest include 注册。
- 9.2 纯逻辑迁移 ✅：envelope/format/schema/protocol/chart-math/gantt-math/line-diff 七模块 git mv 入包（零依赖、零 react）；原位置留 re-export 薄壳（删壳条件：全仓 import 迁移完毕）。迁移后 ui-blocks 71 例 + rewind 59 例全绿。
- 9.3 边界门禁 ✅：`scripts/tests/session-ui-boundary.test.mjs` 4/4——包内禁 import electron/src/main/src/renderer、纯逻辑模块禁 react、薄壳只许 re-export 不许长新逻辑。
- 9.4 fixture 回归第一层 ✅：`packages/session-ui/fixtures/`（fixture 只放数据，渲染逻辑永远在组件——opencode stories 原则）+ line-diff 行模型对 4 组 fixture（mixed/pureInsert/pureDelete/oversized 降级）的 vitest 快照。组件 DOM 快照与真截图阶段待组件迁入后进行。
- 9.5 待续增量：①React 组件层（components/、host、runtime、engine）迁包——红色级变更，需逐块迁移+薄壳；②删壳收口；③CI 真截图（playwright component test 或 e2e，Windows 桌面跑不了 e2e 的既有约束）。

#### T10 发布产物校验和 + 更新通道 — ✅ 完成

- 10.1 现状探查 ✅：`includePrereleaseUpdates` 设置项已接线 beta 通道（`fetchLatestGitHubRelease(slug, fetch, includePrerelease)`），CI release.yml 已生成 SHA256SUMS.txt 并随 release 上传——缺口只在下载消费端。
- 10.2 校验和验证核心 ✅：`src/main/update-verify.ts`——parseChecksumManifest（sha256sum 双空格格式，坏行抛错）/verifyArtifactAgainstManifest。拒绝契约：文件缺失/摘要不符/manifest 无条目/格式损坏一律 reject 不静默放行。
- 10.3 全链路接线 ✅：github-release-check 从 assets 提取 SHA256SUMS.txt URL → AppUpdateAvailableInfo.checksumsUrl → 更新对话框传入 → app-update-download 下载完成后启动安装器**之前**强制验证；清单拉取失败/不符删除已下载文件并拒绝启动（`checksum_rejected:` 错误）。
- 10.4 测试 ✅：`src/main/__tests__/update-verify.test.ts` 17 例全绿（四种拒绝路径 + verified + 资产查找）；app-update-download 既有测试不回归；门禁 web/node tsc 0 error、eslint 干净、test:scripts 304/304。

## Phase 2.6 · 审查修复轮（2026-11-18，commit ce47910 之后）

对上一批改动做了一次逐块审查（不是"跑一遍门禁"），发现的问题是**门禁全绿也照样存在**的，因此每条都补了能单独变红的观察测试。

| # | 缺陷 | 根因 | 修复 | 见证测试 |
|---|---|---|---|---|
| R1 | 崩溃归因永远是 0：启动 `sweep` / `ipc:worker-fatal.orphanedRuns` 永远扫不到东西 | 转移表把 `run.mark-orphan` 与 `run.release` 一起发，`releaseRun` 按 sessionFile 删整行 → 标记当场被删 | 崩溃分支只发 `mark-orphan`（记录留下来）；终态已知（idle/failed/cancelled/正常退出）才 `release` | `run-ledger.test.ts`「crash survives as an orphan that the next boot sweep reports」 |
| R2 | 设了目标但模型收不到 `<goal>` 段，还会把已推送的段撤掉 | 目标存储用原样字符串做 key，渲染层用 `normalizeSessionFileKey`（`C:/a`），`prompt.send` 可能带原生路径（`C:`）→ 查不到 → `setGoal(null)` | `SessionGoalStore` 读写统一归一化 + 存量键自动迁移 | `session-goals.test.ts`「resolves the same session for native and normalized spellings」 |
| R3 | 模型正常的进度写法被判无效 → 连续 3 轮"停滞"停机 | 进度行只接受纯数字，`GOAL-PROGRESS: 1,3（说明）` 整行被丢弃 | 取行首编号串，允许后缀说明；用注入文案自身的片段（`本轮完成后`/`标准编号`/…）挡"复述指令" | `session-goal.test.ts`「reads the indices when the model annotates the line」 |
| R4 | AI 任务快照会删掉用户同名的手写任务（不可恢复） | 升级路径按"名字含 ` (AI)`"推断归属，连带删除基底，只保护 `pi-app-exact` | 基底只有在与 `(AI)` 副本 `command/args/cwd/dependsOn/kind` 完全一致时才敢删 | `workspace-tasks.test.ts`「keeps a hand-written task that merely shares the label」 |
| R5 | 运行面板展开后失败工具列表不再更新 | render 里 `useUIStore.getState()`，不订阅 | 展开时才订阅 `timelineItems`（收着时返回同一常量，不随流式 token 重渲） | `run-panel.test.tsx`（旧实现下该用例红） |
| R6 | 通道名非字面量时白名单静默漏项，门禁照样绿（preload 运行时拒） | `gen:ipc` 只 warn | `--check` 与写入模式都硬失败 | `ipc-channels-generated.test.mjs` + 实跑 `--check` |
| R7 | 文档声称"12 个事件通道 = 全集"，实际用变量的发送全漏 | 只扫 `webContents.send('字面量')` | 生成物新增「动态事件通道（未收录）」清单（实为 7 处：browser/update/terminal 等） | 生成物 diff |
| R8 | 展开的工具卡里 `outputText` / `imageText` 是死代码，每次展开白跑两次 `JSON.stringify` | `no-unused-vars` 被关，死变量能过门禁 | 删除；把"规则被关"记进技术债 | eslint 实测 |
| R9 | `models.json` 被 agent 在 turn 中途改 → 立刻广播 `reloadModels`，正在跑的 worker 被换模型表 | 广播不区分忙闲 | 忙的槽位推迟到 turn 结束再补，并补发一次 `ipc:model-catalog-changed` | `tsc` + 结构边界门禁（无行为测试，见技术债） |
| R10 | 目标条「清除」一次误点就丢目标 + 注入段 | 无二次确认（同批次里"删除运行组合"已有两段式） | 两段式确认（4s 自动退回） | `goal-bar.test.tsx` |
| R11 | `file://server/share/a` 掉成 `server/share/a` | UNC 前缀被吃掉 | 补回 `//`，并区分 `file://C:/…` | `workspace-files-types.test.ts` |

**本轮验收（实测）**

| 命令 | 结果 |
|---|---|
| `node scripts/generate-ipc-channels.mjs --check` | ✅ 无漂移（273 invoke / 12 事件 / 7 动态未收录） |
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 0 error |
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 0 error |
| `npx eslint .` | ✅ 0 error（5 条既有 warning） |
| `npm run test:unit` | ✅ **425 文件 / 2471 例 / 0 失败**（本轮 +3 文件 / +17 例） |
| `npm run test:scripts` | ✅ 99 文件 / 304 例 / 0 失败 |

`session-shell-stream-switch-race.test.ts` 未修改，仍随全量通过。

## Phase 2.7 · UI 归位 + e2e 修复轮（2026-11-18）

用户反馈：侧栏「项目」标题行里两个迷你开关「太丑、图标看不出来、不知道干什么」。顺带把 e2e 整套跑通。

| # | 改动 | 性质 |
|---|---|---|
| U1 | 「对话名跟随最新消息」「项目手动排序」从侧栏标题行移到 **设置 → 通用 → 侧栏**，标准 Switch + 一句说明；侧栏标题行只剩「隐藏的项目」「打开文件夹」 | 用户要求 |
| U2 | 两个功能仍需在侧栏生效：设置里写入后广播 `pi-desktop:settings-changed`，侧栏重读；删掉 `.project-toggle*` / `.project-tool-sep` 共约 40 行 CSS | 清理 |
| R12 | **分支切换器挂回状态栏**：36d46e0 侧栏改版时 `BranchStatusTrigger` 从状态栏消失，导致分支切换/新建/冲突暂存整块无入口、命令面板的「切换分支」是空操作 | 产品缺陷（恢复入口） |
| R13 | **终端分屏入口挂回**：`splitTab` / pane 头 / 拖动分隔条 / 关闭 pane 都在，但没有任何按钮能加 pane；工具栏加「向下拆分」（≤4 pane，满了禁用） | 产品缺陷（恢复入口） |
| R14 | **浏览器工具延迟加载的顺序 bug**：capabilities 消息先到、tool_search 后到时，第一轮只能全部直declare，之后切到 deferred 仍把 12 个非 core 工具当成「已通过 tool_search 加载」保留 → 每个会话每次请求多带整套工具定义。修法：只有上一轮本来就是 deferred，才认这些工具是「加载过的」 | 回归（有单测见证） |
| E1 | e2e 修 11 个用例（详见下表） | 测试债 |
| E2 | `zz-ui-review`（5 分钟、断言很少的人工巡检）默认跳过：`UI_REVIEW=1` 才跑 | 测试债 |

e2e 逐个失败的根因（都是界面改了、用例没跟）：

| 用例 | 原因 | 处理 |
|---|---|---|
| `sidebar-reorder` | 断言已删除的「切换项目排序」按钮 + 已按设计移除的会话级拖拽 | 改用 role=switch / 新排序语义；右键菜单 portal 重试 |
| `capability-cache` | 内置浏览器已默认开启，用例前提「起始关闭」失效 | 改成 默认开 → 关 → 再开，仍断言缓存前缀逐字不变 |
| `scripted-agent` 助手 | 浏览器模式单选项文案改了（Built-in → This app / 内置 → 本应用内置） | 正则同时兼容中英新旧 |
| `branch-switch` | 分支切换器没有入口了（见 R12） | 恢复入口 |
| `git-workbench` | 分支页改成「New branch name + Create」 | 更新选择器 |
| `files-workbench`（第 4 个） | 新项目默认面板由 run 改 files | 断言默认面板 + 不继承标签页 |
| `terminal` | 分屏按钮不存在（见 R13）；且 xterm 会吞掉聚焦后第一个按键 | 恢复按钮；先 `press('End')` 吃掉首键再输入 |
| `browser-agent` / `browser-runtime` | core 工具集从 6 个扩到 10 个（BROWSER_CORE_TOOLS），用例里写死旧集合；会话 2 的浏览器是「自动挂载」而非关闭 | 断言对齐 `BROWSER_CORE_TOOLS`、tool_search 后工具变多、自动挂载=工具已声明 |
| `browser-annotate-scroll` | 标签条改成「有一个标签就显示」，新建标签移到条尾 + 号 | 更新交互路径 |
| `browser`（bounds） | 视图 bounds 跟随占位元素是异步的，满载时一次比较会差 100px | 改 `expect.poll` 收敛 |

**验收（实测）**

| 命令 | 结果 |
|---|---|
| `env -u ELECTRON_RUN_AS_NODE npx playwright test` | ✅ **60 passed / 1 skipped / 0 failed**（9.8 分钟，首次全绿） |
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 0 |
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 0 |
| `npx eslint .` | ✅ 0 error |
| `npm run test:unit` | ✅ 426 文件 / 2477 例（新增 1 例：浏览器工具延迟加载的顺序回归） |
| `npm run test:scripts` | ✅ 99 文件 / 304 例 |

> 本机注意：shell 里常驻 `ELECTRON_RUN_AS_NODE=1`，Electron 会退化成 node 跑 `out/main/index.js`，e2e 一律报 `Process failed to launch!`。跑 e2e 前用 `env -u ELECTRON_RUN_AS_NODE`（写进了本文档，避免下次再踩）。
**本轮明确不改的**：
- `afterPromptSent` 与 run 结算各刷一次会话列表 —— `refreshWorkspaceSessionLists` 已有 per-workspace single-flight，两处刷新时点不同（发完 / 这一轮结束），合并反而会让侧栏数据变旧。
- `@typescript-eslint/no-unused-vars` 保持 `off`：实测打开后有 **170 处**存量违规，会淹掉真正的信号。要开就按预算型门禁（先记 170，只许降）单独排一轮，不要混在功能改动里。

## 已登记的技术债（本轮不做，写在这里防丢）
1. `IpcMethodMap`（`packages/shared/ipc-contract.ts`）与实现脱节：266 处 handler 全用字面量，`ipcChannel()` **0 次使用**。T1 后白名单已自动同步，但 request/response 类型仍未从注册点推导 → 下一步让 `registerHandlerWithSchema` 反推类型，逐步淘汰手写接口。
2. 仓库根目录有 6 个游离调试文件（`_check.ps1`、`_check.txt`、`_filter.ps1`、`_full.txt`、`_probe.ps1`、`_probe.txt`、`_parse.mjs`），非本次产物，未清理；建议加入 `.gitignore` 或删除。
3. `handleSlotExit` 的 `autoRestartEnabled=false` 行为本轮未改（只增加可观测性）。若将来要"崩溃后自动续跑会话"，需要产品决策 + T5 的状态机。
4. `packages/shared/feature-flags.ts` 目前只有基建与单测，**尚无读取点**；第一个接入点建议放在 G2（`plugin_manager`）或 T8（`theme_json_presets`），不要为了"用上"而给现有稳定功能套开关。
5. `models.json` 监听对「正在跑 turn 的槽位」是推迟重载（Phase 2.6 R9），但**没有行为测试**：`worker-manager` 的槽位池需要真实 transport 才能驱动。要补得先给 `worker-manager` 抽一层可注入的 transport（Phase 3 一起做，别在功能改动里顺手改）。
6. `@typescript-eslint/no-unused-vars` 目前是 `off`（实测打开有 170 处存量违规）。建议按预算型门禁单开一轮：先把它设成 `warn` + 记 170 的基线测试，再逐月降。在此之前 R8 这类死代码只能靠 review 抓。

## R14 模型设置重构（默认模型移除 / 生图独立页 / 供应商弹窗化 / 订阅登录）

用户的判断是「模型页本末倒置」：默认模型每次对话都要选，不该在设置里再设一遍；插件模型要先有供应商才谈得上；生图和供应商挤在同一页。按这个顺序重排。

| # | 改动 | 位置 |
|---|---|---|
| 1 | 删掉「默认模型与思考」区，新会话由 SDK `findInitialModel` 自动取第一个可用模型（`settings.defaultProvider/defaultModel` 留空即走这条回退链） | 删除 `features/settings/model-defaults-section.tsx` + 单测；`npm run check:i18n` 同步删除 `modelDefaults` 词条 |
| 2 | 保留「模型切换范围」「按模型绑定思考等级」，收进可折叠的「高级」卡片，草稿切片 id 改为 `model-advanced` | 新建 `features/settings/model-runtime-advanced.tsx`（`changedModelAdvancedSettings`、`ModelRuntimeAdvanced`），`models-settings-panel.tsx` 末尾挂载 |
| 3 | 生图从模型页拆成设置独立入口「生图模型配置」 | 新建 `image-gen-settings-page.tsx`；`settings-page.tsx` 加 `imageGen` 到 `SettingsPage` / `NAV_GROUPS`（agent 组，`Image` 图标）/ `WIDE_PAGES` / 渲染分支；`ImageGenSettings({ showHeading })` 让独立页不重复标题 |
| 4 | 添加供应商改成「选模板 → 连接信息弹窗 → 保存才落 draft」；卡片只做摘要，随时「编辑连接信息」再打开同一弹窗 | 新建 `provider-config-dialog.tsx`（`ProviderConfigDialog` / `ProviderDraft`，缺 scheme 自动补 `http://`，本地网关可直接填 `localhost:11434`）；`models-settings-panel.tsx` 的 `addFromPreset` 只开弹窗、`createProvider` 才写；`models-provider-card.tsx` 展开体去掉 4 个输入框改为按钮行 |
| 5 | 订阅（OAuth）登录：主进程跑 SDK 自己的 `ModelRuntime.login`，凭据由 SDK 写 `auth.json`（与终端 pi 共用） | 新建 `src/main/ipc/handlers/model-auth.ts`（`model.auth.providers/login/answer/cancel/logout`，`registerHandlerWithSchema` 全量校验，`sendEvent` 推 `model-auth` 事件）；`packages/shared/app-events.ts` 加 `ModelAuthEvent`；`app-event-session.ts` 加 `model-auth` 排除会话作用域；新建 `features/settings/model-auth-dialog.tsx`；`models-sdk-provider-section.tsx` 每个 provider 行加「登录（OAuth）/ 用 API Key 登录 / 退出登录」 |

**高级卡片说明**：删除「默认模型与思考」整块后，仍有两项是「按模型 / 按范围」而非「默认」语义，收进模型页末尾的可折叠卡片 `data-testid="model-advanced"`（`model-runtime-advanced.tsx`，脏切片 id 改成 `model-advanced`，与旧的 `model-defaults` 不冲突）：

- 模型切换范围 → pi `enabledModels`，逗号分隔支持通配；清空写 `null`（IPC 会丢 `undefined`）。
- 按模型绑定思考等级 → pi `modelThinkingLevels`，与终端 pi ≥ 0.84 共用同一份设置。

新增单测：`provider-config-dialog.test.tsx`（6 例）、`model-runtime-advanced.test.tsx`（3 例：只回改动键 / 改等级 / 新增绑定）。两个已知陷阱：`SettingRow` 会把 children 包进 `role="group"`，`getByLabelText` 会命中多个 → 用 `findByPlaceholderText`；`configBaseUrlRequired` 的英文文案是 "Endpoint is required" 而不是 "Base URL is required"。

实测的订阅能力：44 个内置 provider 里 9 个带 OAuth —— `anthropic`（Claude Pro/Max）、`github-copilot`、`kimi-coding`、`meta`、`openai`（Sign in with ChatGPT）、`openai-codex`（ChatGPT Plus/Pro）、`openrouter`、`radius`、`xai`（SuperGrok / X Premium）；其余 40 个有 `apiKey.login`（amazon-bedrock / anthropic / azure / deepseek / google / groq / mistral / moonshotai / openai / openrouter / together / vercel-ai-gateway / xai / zai / magpie 等），走「用 API Key 登录」由 SDK 校验并写 `auth.json`，不再要求手改 models.json。

SDK 段落的 `model.auth.providers` 是**惰性加载**的：展开 SDK 供应商 `<details>` 才拉一次（`authLoaded` 标志）。原因不是性能，而是 `models-settings-panel.test.tsx` 对 `model.list` 调用序列有精确断言，挂载时多发 IPC 会打破它。

**验收（实测）**

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 0 |
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 0 |
| `node scripts/check-i18n-parity.mjs` | ✅ locales are in parity |
| `npx eslint .`（目标文件） | ✅ 0 |
| `npm run gen:ipc` | ✅ 322 invoke / 12 event 通道（新增 5 个 `ipc:model.auth.*`） |
| `npm run test:unit` | ✅ 470 文件 / 2855 例通过；1 个既有失败 `scripts/relay/server.test.mjs`（rolldown 解析 `scripts/relay/server.mjs` 的 shebang，commit e13380f 引入，与本轮无关） |
| `npm run test:scripts` | 4 个既有失败（`incomplete-assistant-timeline` / `ipc-schema-coverage` 56>55 / `session-goal-contract` / `structure-boundaries`），本轮未新增未校验 handler（5 个新通道全部 `registerHandlerWithSchema`），计数未变 |

> 订阅登录的 `getDeviceId` 复用生图身份里的安装 UUID —— 「Sign in with ChatGPT」要求 `urn:uuid:<uuid>`，否则直接报 "requires a device ID (UUID)"。

---

## worktree 删除安全 + 隐藏/移除项目关终端（分支 fix/worktree-safety，用户 m00923 批准）

- 背景：worktree 评审（m00922）发现删除无运行会话保护、确认文案不提示丢改动；用户确认隐藏/移除后终端确实还挂着（hide/remove 只改列表不动 terminal store）。
- 改动（分身 `E:/gitWarehouse/maxv/Pi-mx-Desktop.worktrees/fix-worktree-safety`）：
  1. `worktrees-panel.tsx handleRemove`：删前先 `ipc:desktop.killWorker` 逐个停掉该分身运行中会话，再 `closeWorkspaceTerminals([path])` 关终端；确认条拼出“将丢弃 X 个未提交改动 / 将先停止 N 个运行中会话并关闭它的终端”。
  2. 新增 `terminal/close-workspace-terminals.ts`：按 workspace 相等或 cwd 落在目录下匹配 tab，逐 pane `closePane + disposeTerminalInstance + terminal.kill`（跟手动点 × 同链路），返回关闭数。
  3. `project-sidebar.tsx hideProjects` / `project-context-menu.tsx runRemove` 成功后调它；`runDeleteWorktree`（侧栏删次级分身）同样收终端。
  4. 附带 `npm run gen:ipc`：补上基线就缺的 8 个通道（delegate.task* + purge.*Versions，主分支已修但未提交，分身基线没有）。

**验收（分身内实测）**

| 命令 | 结果 |
|---|---|
| `tsc -p tsconfig.web.json` / `tsconfig.node.json` | ✅ 0 |
| `eslint`（5 个改动文件） | ✅ 0 |
| `vitest` 新增 `close-workspace-terminals.test.ts` 3 例 + store/git-worktrees/desktop-worktrees | ✅ 全过 |
| `npm run test:scripts` | ✅ 97 文件 293 通过（gen:ipc 后） |

- 已知取舍：撤销“从列表移除”不会复活已关终端；隐藏/移除不碰 AI 会话（只关终端，会话照跑，用户只要求了终端）。

## 破甲三档 + 按会话档位（用户需求，m00415/m00432/m00438 批准实施）

- 全局三档（纯表现层）：`完全破甲（max）/ 保留规则（standard）/ 关闭` 一段式 `Seg` 选择器替换原来的启用 Toggle；`接管强度 / 强度 / 思考引导 / 首轮示范` 收进「高级微调」折叠（默认收起）。手调 thinking/primer 时顺手把预设 mode 落盘再切 custom（与 `setPurgeMode` 同规则，所见即所得）。
- 胶囊：继承全局开时也高亮（之前灰色像没开）；单击照旧只翻开/关，右键/小箭头菜单选本会话档位「跟随全局 / 完全破甲 / 保留规则 / 关闭」（第 4 项删条目回继承，治好"点过就回不去"）。
- 会话强度：`PurgeSessionOverride += strength`（只认 max/standard/light），`purge.setSession` schema+handler 透传；扩展 `resources/purge/pi-app-purge.ts` 的 `SessionOverride/readSessions/mergeSession` 同步（会话 strength 优先于全局），随 `ensurePurgeInstalled` 每次启动覆盖下发。
- 暗坑（已处理）：全局 strength 预设会盖掉散装 mode —— `resolvePresetMode` 在手调落盘时先物化当前预设的 mode。

**验收（实测）**

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 仅既有 `esbuild` 缺失（`offline-assets-plugin.ts`，未动） |
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 仅既有 5 个 `workspace-files`（mammoth/pdfjs，未动） |
| `npx eslint`（目标文件） | ✅ 0 |
| `node scripts/check-i18n-parity.mjs` | ✅ parity |
| `npm run gen:ipc` | ✅ 顺手补上既往漏登记的 8 个通道（`delegate.task*` 3 + `purge.*Versions/readPersona` 5），`test:scripts` 的 2 个既有失败随之转绿 |
| `npm run test:scripts` | ✅ pass 全部（含新增通道登记） |
| `npm run test:unit`（vitest） | ⚠️ 跑不起来：`vitest.config.ts` 加载被既有 `esbuild` 缺失卡住（与本轮无关）；purge 单测已同步更新（三档 + 会话强度 3 例），待依赖补装后跑 |

---

## 画布 HTML 预览脚本被生产包 CSP 拦截 → 改走 pi-canvas-preview:// 协议（用户 m00651 报障，m00724 批准立项真修）

- 根因：主进程生产包对所有响应头注入 `script-src 'self'`（`src/main/index.ts`，dev 跳过）；srcdoc iframe 会继承它 → 预览内联 `<script>` 被静默拦截（无报错、无运行、无 noscript），静态内容正常。排查时曾误判为 `<>` 转义问题（v3 零尖括号版同样全灭后排除）。
- 修法：新增 `pi-canvas-preview://view/<token>?v=<n>` 协议承载预览文档（自带 `script-src 'unsafe-inline'` CSP + `no-store`），iframe 改 `srcDoc`→`src`，沙盒 `allow-scripts`（无 allow-same-origin）不变。文件：`src/main/canvas/preview-store.ts`（纯模块：不可猜 token/8MB 上限/64 份 LRU）、`preview-protocol.ts`（scheme+handle）、`canvas-integration.ts`（早注册/晚安装/退出清理）、`index.ts`（接线 + 全局 CSP 注入豁免预览协议）、`canvas.ts` handlers（preview.register/update/revoke 三通道）、`sandbox-html-surface.tsx`（注册→设 src，失败回退 srcDoc）。
- 副作用（接受）：`gen:ipc` 顺带把之前漏登记的通道一并补齐（白名单 +3 preview，另有 delegate/purge 既往漂移）。

**验收（实测）**

| 命令 | 结果 |
|---|---|
| `node scripts/tests/canvas-preview-protocol.test.mjs`（新增 6 例） | ✅ pass 6 / fail 0 |
| store 逻辑直跑（tsc 编译后 node 实测 register/parse/update/revoke/拒绝空串） | ✅ 全过 |
| `npx tsc -p tsconfig.node.json --noEmit` | ✅ 仅既有 `esbuild` 缺失（未动） |
| `npx tsc -p tsconfig.web.json --noEmit` | ✅ 仅既有 5 个 mammoth/pdfjs（未动） |
| `npx eslint`（7 个改动文件） | ✅ 0 |
| `npm run test:scripts` | ✅ 98 文件 pass 299 / fail 0 |
| `npm run test:unit`（vitest） | ⚠️ 既有 `esbuild` 缺失跑不起来（与本轮无关） |

- 待用户侧：重启/重编 App 后生效（当前运行中的旧二进制仍是 srcDoc 逻辑）；`generated-demos/particle-field.html` 可直接双击用系统浏览器看完整交互。

---

## Worktrees 列表优化：图标改文字 + 一键合到主工作区（用户 m01068 批准）

- 背景：用户嫌行右侧图标看不懂，且合并要手动操作。
- 改动（main 上直接做，分身已合回删除）：
  1. `worktrees-panel.tsx`：行操作区 6 个图标按钮改文字——新对话 / 终端 / 文件夹 / 复制 / 进入 / 删除；新增「合到主工作区」（绿色，仅非 main 有分支行合并中显示"合并中…"）。
  2. `git-worktree-ops.ts` 新增 `mergeWorktreeBranchIntoMain`：锁内执行`merge --no-ff`；主/分身任一脏拒绝（分身脏会提示未提交内容合并不进来）；同名/空名/主不在分支上拒绝；失败自动 `merge --abort` 不留半截冲突。
  3. 新通道 `ipc:desktop.mergeWorktreeIntoMain`（workspaceId+worktreePath→查 listing 取分支调 op），`gen:ipc` 后 438 invoke 通道。
  4. 单测 `git-worktree-ops.test.ts`（真仓 5 例：成功合并/主脏拒/分身脏拒/冲突自动 abort 后干净/同名空名拒）。

**验收（main 实测）**

| 命令 | 结果 |
|---|---|
| `tsc web/node` | ✅ 0 |
| `eslint`（4 文件） | ✅ 0 |
| `vitest` 新增 5 例 + 终端/枚举/handler 既有 | ✅ 全过 |
| `test:scripts` | ✅ 98 文件 299 通过 |
| `git worktree remove` + `branch -d` | ✅ 分身已删，剩 main 一条 |

---

## Worktree 删除补刀：git 留下的 junction/残留也清掉（用户 m01209 报障）

- 现象：CLI 删分身后 `.worktrees/fix-worktree-safety/` 剩了个 `node_modules` junction（之前为跑门禁手动 `mklink /J` 的尾巴）。`git worktree remove --force` 只删它认识的文件，junction 不跟进去也不删，注册信息清了但目录还在。
- 修法：`removeGitWorktree` 成功后加一行 `rm(worktreePath, { recursive: true, force: true })` 兜底——目录已空时是空操作；剩下 junction 时只删链接本身（Node rm 不跟链接），目标目录不受影响。用户视角：点了删除，文件夹一定没。
- 单测 `git-worktree-ops.test.ts` 新增 1 例：分身里挂 junction（`symlink(..., 'junction')`）再删，断言目录消失且链接目标文件完好。

**验收（main 实测）**：`vitest` 6/6 ✅｜`tsc node` ✅ 0｜`eslint` ✅ 0｜`test:scripts` 98 文件 299 ✅

---

## 远端模型目录代理修复 + 刷新失败警告（用户报 opencode-go 拉不到新模型）

- 根因：SDK 目录刷新（pi.dev/api/models）用裸 Node fetch，不走系统代理；直连被掐断时静默沿用 `~/.pi/agent/models-store.json` 旧缓存，错误文本全链路无人读取（`model.reload` 只 console.warn）。
- 改动：
  1. 新增 `src/main/proxy-env.ts`：app ready 后 `session.resolveProxy('https://pi.dev')` 探测系统代理；`envForForkedNodeProcess()` 给 fork 注入 `NODE_USE_ENV_PROXY=1` + `HTTP(S)_PROXY` + `NO_PROXY`（localhost 绕行）；用户自配代理时只开开关不覆盖。
  2. `session-preview-process.ts` / `worker-manager-pool.ts` 的 `utilityProcess.fork` 传 `env`（Node 24 undici 原生支持环境代理）。
  3. `ipc:model.reload` 返回值加 `catalogRefreshError`/`catalogRefreshWarnings`（失败不再静默）。
  4. `available-models-cache.ts` 记录 `getLastCatalogRefreshInfo()`；设置页两处刷新入口成功后弹 `catalogRefreshFailed`/`catalogRefreshWarnings` toast（8s），i18n zh/en 已补。
  5. `gen:ipc` 后 453 invoke 通道。
- 用户侧临时手动修复已做：`models-store.json` 里 opencode-go 目录已从 12-01 旧版（29 个）替换为 12-10 最新（34 个，含 muse-ember-1.1-free），备份 `models-store.json.bak-dec10`。

**验收（main 实测）**

| 命令 | 结果 |
|---|---|
| `tsc web` / `tsc node` | ✅ 0 |
| `eslint`（9 个改动文件） | ✅ 0 error；全仓 1232 errors 与 HEAD 基线完全一致（存量非本次引入） |
| `test:scripts` | ✅ 100 文件 308 通过 |
| `vitest` 全量 | 41 失败与 HEAD 基线相同（`conf` 缺 projectName 环境问题，stash 对照实验证实非本次引入） |
| Node 环境代理直测 | ✅ `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY=http://127.0.0.1:7897` 下 pi.dev 返回 200 |

---

## 破甲菜单 UI 重设计 + 会话回退时恢复工作区文件（用户 m00561 两项）

### 破甲菜单重设计

- `src/renderer/src/features/composer/composer-purge-toggle.tsx` 重写：
  - 胶囊拆分：左侧盾牌+标签单击切开关，右侧分隔线+ChevronDown 开菜单（替代原先的裸「▾」字符）；
  - 菜单升级为 240px 卡片：头部状态区（琥珀色圆点 + 「破甲生效中/未启用」+ 「本会话」徽标 + 当前档位副行「继承自全局」）、选项行改为 图标+标题+说明副行（跟随全局/完全破甲=移除全部行为约束/保留规则=保留项目规则与安全底线/关闭），选中态用琥珀色标题+Check 图标，行高从单行 22px 升为两行富行；
  - 分组：「跟随全局」与三个覆盖项之间分隔线；
  - Esc/失焦关闭菜单。
- i18n `composer.json` zh/en 补 9 个键（descInheritOn/descInheritOff/descFull/descStandard/descOff/stateOn/stateOff/stateOverride/stateInherited）。

### 会话回退时恢复工作区文件

- 快照来源：pi-rewind@0.5.0（MIT, arpagon）打进安装包内置加载——`resources/pi-rewind/`（裁剪版入口 `index.ts`：只保留检查点写入 hook，去掉 TUI 命令/快捷键/status/上游 `session_before_tree` 恢复钩子，上游恢复用 `git reset --hard` 破坏性太强）；`electron-builder.yml` extraResources +1；`builtin-extensions.ts` 加入 worker 加载列表（无开关——纯被动安全网）。检查点：session 开始 1 个 resume 快照 + 每个有文件改动的轮次结束 1 个 turn 快照（git tree 对象，含未跟踪文件，`refs/pi-checkpoints/*`，跳过 >10MiB 文件/≥200 文件目录/ignored 目录）。
- 恢复实现 `src/main/session-snapshot-restore.ts`（温和版，替代上游 reset --hard）：
  - 选点：不晚于目标消息 timestamp 的最晚检查点（turn_end 第 K 轮的快照含第 K 轮改动 ⇒ 回退到第 T 条用户消息前正确语义）；
  - 对比：快照 tree vs `ls-files --cached --others` 当前全集——内容不同/被删文件逐字节写回（复用 `restoreFileFromTree`，字节级、路径逃逸拒绝）；快照后新增文件进回收站（shell.trashItem，可恢复）；快照时刻已存在的未跟踪文件（commit message `untracked` 行）与 ignored 目录（node_modules 等）、>10MiB 文件不动；已跟踪文件 SHA 一致短路跳过；
  - 不动 git index/HEAD——恢复后用户在源代码管理里自行决定提交/丢弃。
- 链路：`src/main/session-file-meta.ts` 新增 `readEntryTimestampFromFile`（行扫描命中即停，ISO timestamp→ms）；`pi-rewind-read.ts` 新增 `readCheckpointMeta`（解析 `untracked`/`largeFiles`/`largeDirs` JSON 行）；IPC `ipc:rewind.restoreWorkspace`（schemas + handler，`gen:ipc` 后 454 通道）；渲染层 `session-rewind.ts` navigateTree 成功后异步调用并 toast 明确反馈（还原 N 个文件/新增文件已进回收站/无快照仅回退对话/无改动）。
- `resources/pi-rewind/src/{index,commands,ui}.ts` 已删（TUI 部分不需要），保留 core.ts/state.ts 上游原文。

**验收（main 实测）**

| 命令 | 结果 |
|---|---|
| `tsc web` / `tsc node` | ✅ 0 |
| `eslint`（8 个改动文件） | ✅ 0 error |
| `test:scripts` | ✅ 100 文件 308 通过 |
| `session-snapshot-restore.test.ts`（真实 git 仓库集成） | ✅ 3/3：修改还原/删除重建/新增进回收站/快照前用户文件不动/node_modules 不动/非法 SHA 拒绝 |
| `builtin-extensions.test.ts` | ✅ 已按新行为更新（pi-rewind 无开关恒加载） |
| `vitest` 全量 | 40 失败（基线 41 减 1 = 修好 builtin-extensions 那例，其余与 HEAD 基线相同，非本次引入） |

---

## 2026-12-11 全仓审查 + 电脑控制根因修复

### 电脑控制「慢 + 黑屏 + 抢鼠标」根因 ✅

- **根因**：`src/main/pi-packages-sync.ts:122` 把 `pi-agent-computer-use` 钉在 `@0.1.5`，用户 `settings.json` 同步被钉住。**后台输入（不抢鼠标/键盘/焦点）是 0.2.0（2026-11-24）才引入的特性**——0.1.5 的所有输入都走前台抢占，窗口被反复 raise/focus，这就是"慢、抢鼠标、屏幕闪黑"的来源。0.2.x 另有前台回退串行化、agent 光标、窗口 claim 仲裁。
- **处置**：`pi-packages-sync.ts` 版本钉升到 `npm:pi-agent-computer-use@0.2.5`；用户 `settings.json` 同步更新（备份 `settings.json.bak-cu025`）；`~/.pi/agent/npm` 已实际 npm install 到 0.2.5（native runtime cua-driver 0.73.1 就位、sharp 加载正常）。
- **生效条件**：本会话 worker 内存里还是 0.1.5 代码，需**重启 Pi mx** 后新驱动才接管。
- **注意**：0.2.x 新驱动有严格 runtime pin 校验，旧进程持有的驱动必须先退出（本次已 kill 旧 cua-driver.exe）。

### 全仓审查实修项 ✅

1. `src/main/pi-resources-editor.ts`：`SKILL.md`/`.md` 读取失败（坏 symlink、EISDIR、权限拒绝）会中断整轮 skills 扫描 → 已加 per-entry try/catch 跳过。回归测试 `src/main/pi-resources-editor.test.ts`（SKILL.md 是目录的 EISDIR 场景）通过。
2. `src/main/config-store.ts`：vitest/node 环境没有 Electron app，electron-store 推不出 cwd → `Please specify the projectName option` 硬崩（传染一切间接 import 它的测试）。补 `projectName: 'pi-desktop'`（类型断言绕过 electron-store 的 Except 类型收窄，生产 cwd 仍由 userData 决定）。修复后全套测试日志中该类崩溃归零。

### 存量测试债（HEAD 基线 41 failed，stash 对照实验证实非本次引入，记录待清理）

21 个文件 41 例：`packages/shared/right-panels.test.ts`、`src/main/__tests__/sdk-resolve.test.ts`(7)、`worker-host.test.ts`(8)、`src/main/ipc/handlers/magpie-quotas.test.ts`(4)、`src/main/wsl/async-startup.test.ts`(4)、`src/renderer` 侧 composer×3 / timeline×2 / questionnaire-dock / team-board / purge-settings / workbench-chrome 等。形态多为 i18n key 未渲染（测试环境缺资源加载）、role/textbox 选择器过时、scrollIntoView 时序。属测试腐坏为主，建议独立任务逐文件修。

### 门禁

- `tsc` node/web 0 error；eslint 改动文件 0 error；`test:scripts` 308 pass 0 fail；`test:unit` 41 failed = HEAD 基线同数同集（对照实验 ×3），本次改动 0 新增失败。
