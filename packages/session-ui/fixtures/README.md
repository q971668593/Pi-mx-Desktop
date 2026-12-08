# session-ui fixtures（T9）

fixture = 渲染回归的输入数据。每个 fixture 是纯 JSON/TS 对象（无函数无依赖），
描述一个组件的 props 场景。stories/ 下的渲染回归测试把 fixture 喂给真实生产组件，
产出 DOM 快照（jsdom 阶段）或真截图（CI playwright 阶段）对比。

规则：
- fixture 只放数据，渲染逻辑永远在组件里——opencode「Render the real production
  component rather than a visual copy」原则；
- fixture 覆盖组件的关键状态维度（空/正常/超长/异常），不只放 happy path；
- 改组件视觉行为时预期快照变化，用 `npx vitest run -u` 更新并 review diff。
