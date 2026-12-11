# pi-rewind（桌面端裁剪版）

来源：pi-rewind@0.5.0（MIT，arpagon，https://github.com/arpagon/pi-rewind）

与上游的差异：
- `index.ts` 是桌面端入口：只保留检查点写入（resume 快照 + 每个改动轮次的 turn 快照），
  去掉了 /rewind 命令、Esc+Esc 快捷键、status bar，以及 session_before_fork /
  session_before_tree 钩子——上游钩子里的恢复用 `git reset --hard`，破坏性太强。
- 文件恢复由桌面端主进程实现：会话回退时按快照 tree 温和还原工作区
  （不动 index/HEAD，新增文件进回收站），见 `src/main/session-snapshot-restore.ts`。
- `src/core.ts`、`src/state.ts` 为上游原文，未改动。

加载方式：与 billion-context 相同，桌面端按文件加载（`builtin-extensions.ts`），
不写用户的 `~/.pi/agent/settings.json`，不影响终端版 pi。
