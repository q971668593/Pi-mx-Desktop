# pi-app 架构上下文（审计 / 重构用）

### 2026-12-07 T9 抽包策略：薄壳渐进迁移，不一把梭

session-ui 抽包分增量执行，每个增量独立可验收可回滚：

1. **纯逻辑先行**：envelope/format/schema/protocol/chart-math/gantt-math/line-diff 零依赖零 React，先迁进 `packages/session-ui`，原位置留 re-export 薄壳——消费方无感，测试不动。
2. **薄壳是过渡不是终态**：薄壳只许 re-export（契约测试守门，不许长新逻辑），全仓 import 迁移到 `@session-ui/` 后统一删壳。
3. **边界用测试锁死**：`scripts/tests/session-ui-boundary.test.mjs` 禁包内 import electron/src/main/src/renderer/react（纯逻辑模块），违反即 CI 红。
4. **fixture 回归先行于组件迁移**：组件未动，行模型快照先锁——迁移组件时有既有快照做行为见证。opencode 原则：fixture 只放数据，渲染逻辑永远在组件。
5. **不抄 opencode 的部分**：33 包 monorepo + turbo 是反面教材（PLAN §6 已有结论）；我们只抽 session-ui 一个包，单包 npm 结构不变。

## 决策记录：侧栏项目固定顺序（2026）

侧栏项目列表默认按最近使用（MRU）排序：打开项目时 `configStore.addRecentProject` 把项目移到最前，且当前工作区始终置顶（`project-sidebar.tsx` 的 `diskPaths`）。新增配置项 `recentProjectsFixedOrder`（默认 `false`，保持 MRU 行为）：开启后 `nextRecentProjects` 不再移动已有项目（新项目追加到末尾），侧栏按存储顺序展示且当前项目不置顶（仅高亮）。纯函数：`src/main/recent-projects.ts`、`src/renderer/src/features/workspace/project-folder-order.ts`。设置页「最近项目」区开关直接写配置并派发 `pi-desktop:settings-changed` 事件通知侧栏即时重排。

**闪烁根因（勿回退）**：`ui-store.setWorkspace` 曾把当前工作区 unshift 到 `recentProjects` 最前——固定模式下侧栏先跳顶，随后 `reloadSidebarSettings` 从主进程拉回真实顺序——先跳再弹回 = 每次切换可见闪烁。修复：`setWorkspace` 不再重排 `recentProjects`（侧栏顺序以主进程配置为唯一事实源；MRU 模式由 `projectFolderOrder` 的“当前置顶”规则兜底即时显示）。另：`reloadSidebarSettings` 在顺序无变化时保持数组引用稳定，避免固定模式下每次切换都触发整个侧栏重渲染。
### 决策记录：T6 快照只做读取层，不重造存储（2026-12-07）

pi-rewind 检查点 commit 已把整棵工作树 tree SHA 存进用户仓库对象库（`refs/pi-checkpoints/*`，commit message 含 `worktree-tree` 行）——**内容寻址天然成立**：tree SHA 相同 = 内容相同，diff 零成本短路。T6 快照对比只做只读读取 + 单文件受控回写（`src/main/snapshot-tree.ts`），pi-rewind 扩展本身一行未改。opencode 的独立 git dir + 专用 stage 机制**故意不抄**：在已用主仓库对象库的前提下再开一份 git dir 是重复存储 + 双重 GC 负担。restore 写工作区但不动 index/HEAD——用户随后用 git-workspace 决定 stage/commit/revert，快照层不越权做版本控制决策。

## 会话树交互术语（glossary）

- **查看跳转（view-jump）**：单击会话树节点，时间线非破坏性定位到该节点对应的消息。历史未加载时先触发只读补拉，加载完成后再跳转；不改变会话叶子、不回退、不打断用户输入。
- **回退（rewind）**：双击会话树节点或使用回退按钮，将会话当前位置移动到该节点（改变叶子，可再回退恢复）。
- **全局统一**：右栏会话树面板与双击 Esc 的会话树浮层交互一致：单击或 Enter=查看跳转，双击=回退。

### 决策记录：单击=查看、双击=回退（2026）

会话树曾两次被改错：`a34ffa2` 把单击改成仅选中（“点击没反应”），后续提交又把单击改成直接回退（破坏性）。正确语义：**单击/Enter=非破坏性查看跳转**（时间线定位到该节点，不改叶子、不打扰输入；未加载的历史只读补拉并增量合并，时间线始终代表真实最新）；**双击=回退**（navigateTree）。勿再改为“单击=回退”。

## 进程边界

| 进程 | 目录 | 职责 |
|------|------|------|
| Main | `src/main/` | 窗口、IPC、`config-store`、Worker 生命周期、sandbox 工作区 |
| Preload | `src/preload/` | `contextBridge` → `piDesktop`；`invoke` 仅允许 `packages/shared/ipc-channels.ts` |
| Renderer | `src/renderer/src/` | React UI；全局状态 `stores/ui-store.ts` |
| Worker | `src/worker/` | Pi SDK 会话；经 Main 桥接 |

## IPC 接缝（单一注册表）

- `src/main/ipc/registry.ts` — `registerHandler` / `sendEvent`
- `src/main/ipc.ts` — `registerAllHandlers()` 引导；逐步迁出内联 `registerHandler`
- `src/main/ipc/handlers/*` — 按域：`dialog`, `workspace`, `workspace-fs`, `session`, `prompt`, `settings`, …
- 契约列表：`packages/shared/ipc-channels.ts`（与 Main 注册必须同步，见 `scripts/tests/ipc-channel-sync.test.mjs`）

## 事件流

Renderer `piDesktop.onEvent` ← Main `sendEvent(win, AppEvent)` ← Worker。

- 类型：`packages/shared/app-events.ts`
- 会话守卫：`packages/shared/app-event-session.ts`
- 归约：`src/renderer/src/stores/apply-app-event.ts`（`ui-store` 调用，勿再把大段 switch 塞回 store）

## 安全默认值

- `src/main/window.ts`：`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` 默认（`PI_RENDERER_SANDBOX=0` 可关；见 `doc/THREAT-MODEL.md`）
- Codex JWT：`src/main/secret-store.ts` + `asr-config-store.ts`（safeStorage，明文迁移）

## 质量门禁

- `npm run typecheck` — web + node
- `npm run test:scripts` — CI `quality.yml`
- `node scripts/ci-audit.mjs` — CI `dependency-audit`（critical 门禁）
- `doc/IPC-CONTRACTS.md` — IPC Backend-API 文档
- FMSM iter14 整改：**sandbox 默认 true**；`test:e2e`；CI `e2e-smoke` + `script-tests-win`；报告 `docs/audit/*iter14*`

## 严苛评分（FMSM 2026-07-01）

| 项 | 严苛分 | PRD 目标 |
|----|--------|----------|
| Overall | **8.0 A**（iter13：FMSM 整改 + PRD gates） | ≥8.0 ✓ |
| Testing | **7.4**（`scripts/tests` 29 文件，`fmsm-prd-gates` ≥27） | ≥7.0 ✓ |
| ipc **36**；ui-store **329**；apply-app-event **71**；worker/index **≤1100** 行；`as any` **≤22** | `worker-session-events` / `worker-timeline` / `worker-compaction-patch` 已拆 |

Trellis：`07-01-fmsm-remediate-a` 已归档 `archive/2026-07/`。威胁模型：`doc/THREAT-MODEL.md`（含 safeStorage）。

## 路线图共识术语（glossary，2026-08-14 访谈确认）

- **pi-app 定位**：用户友好、可靠的界面；底层能力与功能扩展依赖 pi 生态（不在 app 内另造内核或工作流）。相对其它社区 pi UI，选择 pi-app 的理由 = 友好可靠 + 完整生态兼容。
- **双线（已确认定义）**：pi TUI 自身即极客线；pi-app 承担桌面主流线。pi-app 路线图只覆盖桌面主流线，TUI 改进不属本仓库排期（必要时仅作上游依赖追踪）。
- **优先级**：桌面体验是首要任务；工作流功能复用 pi 生态，不预装官方包。
- **迭代节奏**：基础体验周更；大功能 1–3 个月周期迭代。
- **否决记录（第二轮）**：「官方工作流包（batteries-included，plan/todo/cost 预装）」被否决——复用 pi 本身的扩展基建，改为 UI 化插件管理（搜索/安装/卸载，候选待确认）。
- **移动端（C1）**：排在桌面大功能（G3/G4）之后、推广（G5）之前（2026-08-14 调整）；参考 orca；桌面线稳固后启动评估。
- **存量治理（R0）**：对现有功能做 review / rethink / 精简 / 修复，路线图最高优先，先于一切新功能。首轮盘点产物：`doc/R0-FEATURE-REVIEW.md`（清单 + 13 个重叠热点 + 三档精简建议）。
- **双轨道骨架**：轨道 1「周更打磨轨」（G1 桌面体验连续小项，每周发版）+ 轨道 2「大功能轨」（G2 插件管理 UI → G3 会话树深化 → G4 多会话并行/subagent 面板化，1–3 个月/项）；之后 C1 移动端；G5 推广为最后一项；里程碑 M1/M2/M3 是验收点而非硬排期。
- **非目标（明确不做）**：权限审批弹窗（已移除，坚持事后审查）、官方预装包（已否决）、MCP 官方包（归社区）、TUI 上游改造（pi-mono 极客线）、app 内另造内核/与 CLI 数据分叉。
- **执行方式**：模型辅助快速迭代开发；周更轨小改动快速回归，大功能轨 1–3 个月立项迭代。
- 完整路线图见 `doc/ROADMAP.md`（2026-08-14 共识定稿）。
- **路线图语言要求**：`doc/ROADMAP.md` 面向普通人，讲人话、无行话黑话，宁可啰嗦。
- **基建服务插件**：pi-app 已有的基建能力（展示/交互原语）以通用组件形式服务插件（例：schema 驱动的配置表单，下拉框代替手填 JSON 字段）；约束：核心必须保持精简、可维护、不臃肿——原语必须通用可复用，禁止为单个插件写专用代码。
- **G2 范围（2026-08-14）**：插件管理界面 = 搜索/安装/卸载 + 配置表单；明确**不做**「任意 JSON 文件通用编辑器」（无 schema 做不了下拉框，属范围蔓延）。
- **配置表单实现约束**：字段说明放 adapter 配置（沿用 builtin/用户/项目三层覆盖），不改 npm 包；写回走 pi SDK 设置语义（合并+锁），与终端版不冲突；先静态 schema MVP，动态选项后置。
- **M2 拆两段**：先搜索/安装/卸载（1 个月内），后配置表单（随后 1–2 个月）。

## composer 撤销 / 光标术语（glossary，2026 访谈确认）

- **原生编辑（native edit）**：浏览器自己执行的输入（输入法组合、原生 Shift+Enter、原生粘贴），参与 Chromium 的 contenteditable 撤销栈。
- **程序化插入（programmatic insert）**：JS 手动改 DOM（`insertTextAtCursor`、直接 `insertNode`、JS 调 `execCommand('insertText')`）——**会污染原生撤销栈**：之后按 Ctrl+Z 会把整个输入（含粘贴前输入的内容）整段清空。只有浏览器自己执行的插入可正常撤销/重做。
- **换行表示**：草稿、历史和预填文本使用包含 `\n` 的文本节点，配合 `white-space: pre-wrap`，方向键和退格交给浏览器处理。文本末尾为 `\n` 时附加一个光标占位 `<br>`，序列化忽略编辑器末尾的占位 `<br>`。附件两侧仍保留 ZWSP 光标锚点。

### 决策记录：纯文本粘贴走浏览器原生插入（2026）

composer 曾对纯文本粘贴 `preventDefault` 后手动插 DOM——实测（真实 Chromium 回归脚本 `scripts/regression/composer-undo.mjs`）这会污染撤销栈：输入 "abc" 后粘贴 "hello world"，再 Ctrl+Z 会**清空整个输入**而非回到 "abc"。定案：**文字粘贴交给浏览器原生插入**（`useComposerAttachments.handlePaste` 只对文件/图片类 `preventDefault`）。网页/Word 文字附带 HTML 时，仅在粘贴期间将编辑器切为 `contenteditable="plaintext-only"`，在下一个任务恢复富文本编辑；浏览器采用纯文本格式，保留日志缩进、实际空行和撤销栈，附件 chip 仍可正常插入。不得长期切为纯文本模式，也不得手动改写粘贴后的 DOM。GitHub Actions 日志 HTML 含大量源码缩进和换行，原样粘贴会被 `white-space: pre-wrap` 显示为额外空行，并进入发送文本；`scripts/regression/composer-undo.mjs` 使用真实粘贴 hook 和双格式剪贴板覆盖该问题、撤销/重做及附件旁的选区替换。**附件 chip 用 `execCommand('insertHTML')` 插入**（原生命令，可单独 Ctrl+Z 撤掉；jsdom 无 execCommand 时走手动兜底）。**Shift+Enter 同样改走原生**（不再手动插 br）。已知代价：图片+文字组合粘贴（chip+文本）仍为程序化插入，该组合的撤销不完美，属低频。

### 决策记录：换行文本沿用原生编辑表示（2026）

逐次 input 给 `<br>` 补 ZWSP 会把删光文字后浏览器留下的占位 `<br>` 变成额外空行；再次退格删除 ZWSP 后又会补回，出现退格增加空行。定案：**移除换行 ZWSP 补写，`renderRichTextFromPlain` / `renderRichFromSegments` 直接保留文本中的 `\n`**，末尾空行只附加浏览器所需的占位 `<br>`。单个占位 `<br>` 视为空输入，实际换行隐藏默认提示。`scripts/regression/composer-undo.mjs` 加载真实 `RichInput` 和 DOM 辅助函数，覆盖清空后继续输入、空行退格、草稿末尾换行、跨行方向键和原生撤销。

### 决策记录：图片附件保留文中内联占位并同步渲染顶部缩略图（2026）

拖拽、文件选择或粘贴图片若只进入独立的顶部暂存区而不写入编辑器，会导致正文中失去内联占位胶囊（无法在文字中间指定图片位置）。定案：所有附加文件与图片统一通过 `insertAttachmentAtCursor`（`execCommand('insertHTML')`，支持原生 Ctrl+Z 撤销）在光标处插入 `.rich-attachment-chip` 文中占位；图片同时通过 `stagedImages` 异步加载 `dataUrl`，由顶部附件条关联渲染为 64px 缩略图并支持点击放大预览，文中退格删除或顶部点击移除双向同步。历史气泡用 `ipc:clipboard.readTempImage` 读剪贴板临时图片缩略图（仅限 `userData/clipboard-images/pi-clipboard-*`、8MB 上限），工作区内图片回退走 `ipc:shell.readImagePreview`，当次会话内已暂存的图片直接复用内存缓存，不扩大主进程文件读取范围。代价：临时图片 7 天后被清理，旧消息降级为文件名 chip。

## 模型作用域术语（glossary，2026 访谈确认）

- **会话模型（session model）**：当前会话使用的模型，写入会话 JSONL 的 `model_change` 条目，按会话持久化；重新打开会话时从会话文件恢复。
- **全局默认模型（global default model）**：pi 配置里 `defaultProvider` / `defaultModel`，决定新会话的初始模型；**只由设置页修改**。

### 决策记录：会话内切模型不写全局默认（2026）
pi SDK 的 `AgentSession.setModel()` 会**双写**：会话模型（`agent.state.model` + `appendModelChange`）与全局默认（`settingsManager.setDefaultModelAndProvider`）。上游 pi CLI 的 `/model` 就是这语义（模型选择器代码里注释过「上游语义」），但桌面端有独立的设置页默认模型选择器——静默改写全局默认是意外副作用（在会话 A 切模型 → 新会话 B 莫名继承、设置页默认被改）。定案：**worker `handleSetmodel` 在 `setModel` 前后快照/还原全局默认**（还原前先比较，无变化不写盘；失败路径同样还原，覆盖 SDK 写默认后抛错的场景）。会话 JSONL 已按会话持久化模型，还原不影响会话自身。**`handleSetthinkinglevel` 同理**：SDK 的 `setThinkingLevel` 也会写 `defaultThinkingLevel`，同样快照/还原（无配置时不写）。

## 决策记录：工程门禁（IPC 契约单一事实源 + 运行账本，2026-11）

参考 opencode（`anomalyco/opencode`）的工程手法，把「靠人肉维护的一致性」换成「靠生成 + 门禁」：

- **IPC 白名单是生成物**：唯一事实源是 `src/main` 里的 `registerHandler` / `registerHandlerWithSchema` 调用；`packages/shared/ipc-channels.generated.ts` 与 `doc/IPC-CONTRACTS.generated.md` 由 `npm run gen:ipc` 生成，`scripts/tests/ipc-channels-generated.test.mjs` 检查漂移。**不要在 `ipc-channels.ts` 里手写通道**（该文件只是薄壳，`ipc-channel-sync.test.mjs` 会拦）。上线当次就抓到真实缺陷：`ipc:gitBoard.checkoutCommit` 已注册、渲染层在调用，却从未进白名单。
- **结构边界可执行**：`scripts/tests/structure-boundaries.test.mjs` 守 renderer↛electron/main、`ipcRenderer` 仅限 preload、main↛renderer、shared↛electron。
- **契约测试不再「失败即止」**：`scripts/run-contract-tests.mjs` 跑完全部批次再统一列出失败文件（旧行为会让后面批次根本没跑，例如 `structure-boundaries`）。
- **运行账本**：`src/main/run-ledger.ts` 记录「哪个会话正在跑」（write-ahead claim 的收敛版）；worker 异常退出标孤儿并在 `ipc:worker-fatal` 带出数量，启动时 sweep 遗留记录。只做诊断与归因，不改 pi 的会话数据。
- **特性开关注册表**：`packages/shared/feature-flags.ts`（登记 + `PI_FLAGS` 解析 + 别名 + 退场纪律）。目前尚无读取点，第一个接入点留给 G2 `plugin_manager`。
- **主题 token 契约**：`packages/shared/theme-tokens.ts` 定义「深浅都必须有」的语义 token 与「允许只有深色」清单，`scripts/tests/theme-token-contract.test.mjs` 用真实 `globals.css` 做门禁。新增/改色时不允许只改 `.dark`。
- 方案与任务看板：根目录 `PI-MX-OPTIMIZATION-PLAN.md` / `PI-MX-OPTIMIZATION-TASKS.md`。

## 决策记录：会话目标条与自动循环（2026-11）

「这个会话要达成什么」是 pi 没有的一等公民，但**不能靠改 pi 的数据结构实现**。定案：

- **目标只存 app 私有状态**：`userData/session-goals.json`（按 sessionFile），不进 pi 的 JSONL，也不进与终端版共用的 `~/.pi/agent/settings.json`。理由同 T7：共享配置塞 app 私有状态会互相污染。
- **注入走 system prompt section，不走消息前缀**：每次 turn 前 `workerManager.pushGoalBeforeTurn` 把目标渲染成 `<goal>…</goal>`（`src/worker/worker-goal.ts`，与 `desktop_*` 能力段同一机制）。section 变化由 pi 自己以 system message 同步，历史消息里只有用户真正说过的话；「pinned 前缀」若塞进用户消息，会把每轮都写进 JSONL 并污染可读性。
- **进度由模型声明、主进程落盘**：注入文本约定回复末尾输出 `GOAL-PROGRESS: 1,3`（1 起算，`none` 表示无新增）；渲染层解析后走 `ipc:sessionGoal.markDone`，不做「文本里出现完成就自动打勾」的模糊推断，也不给模型直接改目标状态的能力。
- **自动循环在渲染层、必须带刹车**：run 回到 idle 且还有未达成项才续一轮；连续 3 轮 `remaining` 不下降即停（另有 20 轮上限），跑着/刚按停/压缩中/扩展弹窗挡着输入时不续。刹车是纯函数 `decideGoalLoop`，`scripts/tests/session-goal-contract.test.mjs` 守住「3 轮」「走刹车表」「停下要提示」三条。
- **不为改目标拉起 worker**：写入只在有活 worker 时补推，否则等下一次 `prompt.send`；`pushGoalBeforeTurn` 放在 `sendPrompt/steer/followUp` 上，远端宿主也吃到同一注入。

## 修改审查结论（2026-12-08，T5-T11 交付物系统性复审）

### 修复的真实缺陷（全部带回归测试）

1. **二进制还原数据损坏（最高危）**：`restoreFileFromTree` 原走 utf-8 文本往返 + 截断容忍——
   非 ASCII 字节被 U+FFFD 腐蚀、超 512KB 文件被静默截断写盘。修复：字节级 cat-file
   （`gitExecBinary`，WSL 兼容）、`writeFileSync(bytes)`、文本预览用 NUL 启发式拒绝二进制。
2. **主线程冻结**：snapshot IPC 全部走 `execFileSync`——大仓库 ls-tree/cat-file 冻结整个桌面 UI
   长达秒级。修复：全链路异步化（`gitExecBinary` 异步版，runGitBinary 同步版已删）。
3. **composer 草稿水合竞态**：hydrate 的 await 期间用户开打字，落盘旧草稿会覆盖新鲜输入。
   修复：await 后二次检查内存是否已有值。
4. **git-board 水合写穿竞态**：用户在水合途中写新值，legacy 写穿会覆盖。修复：cache 已有值跳过写穿。
5. **kv key 分隔符注入**：`` 是复合键分隔符，IPC 层原不校验——错位解析 name/key。
   修复：validate 拒绝。
6. **sha256File 整块读内存**：数百 MB 安装包双倍占内存。修复：流式哈希。
7. 杂项：installer launch 日志误标 "silent install"。

### 验证后排除的疑似缺陷

- kv 墓碑遮蔽：`unmarshal(null)` 先判 `json === null` 返回 undefined——语义本就正确，
  所加回归测试在未改实现时即通过（防御性显式分支保留）。
- 主题 hex 校验：zod regex 严格，无 CSS 注入面（font 字段为 null 不开放）。
- write-behind 写交错：SQLite 写同步执行，commit/delete 之间无交错窗口——竞态不成立。

### 接受的已知取舍（不视为缺陷）

- 主进程 SQLite 写本身同步（better-sqlite3 本性）——flush 批量单行，量级微秒级。
- write-behind 崩溃窗口（delay 内的未落盘写）——close() 兜底正常退出零丢失，崩溃场景属协议取舍。
- restore 超大 blob（>512KB cat-file maxBuffer 报错）——显式报错非静默截断，行为正确。
- snapshot IPC 允许任意 cwd——与本应用整体 IPC 信任模型一致（渲染进程受信）。

