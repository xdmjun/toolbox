# 路由决策：JEV 校准 + Skill 仲裁

> 本机/平台专属配置（CLI 路径、skill 名单、API key）按机器注入；未配置时对应小节整体跳过，直接按仲裁表执行。

## JEV 决策路由（先于 Skill 仲裁表取校准决策）

在以下时机，先取 JEV 校准决策再行动（单次批量调用，≈$0.0001，需 `TYPESAFE_API_KEY` 已设 + Node ≥18）。CLI 路径按机器配置：设 `JEV_CLI` 环境变量指向 jev-router 的 `src/cli.js`，或改写下方命令中的路径：

```bash
echo '<ctx-json>' | node "$JEV_CLI"
```

`<ctx-json>` 字段：`request`（用户原始消息，必填）、`signals`（如 `{"has_error_text":true,"error_fingerprint":"cargo E0433","stack":"rust"}`）、`recentFailures`（连续失败轮数，≥2 时必传以触发卡死检测）。

| 时机 | 字段 | auto（≥0.85） | ask（<0.5） |
|---|---|---|---|
| 加载 skill 前 | `skill` | 直接 `use_skill(choice)` | 把 top-2 候选问用户 |
| 是否需要向用户澄清 | `clarification` | 触发 `request_user_input` | 不问，继续 |
| 检索知识库（dao-distill vault）前 | `kbSearch` | 执行检索 | 跳过检索 |
| 联网调研前 | `webResearch`（`action=skip_web` 时） | 按执行/跳过 | 跳过联网 |
| 连续 2+ 轮搜索/命令失败后 | `stuck` | 停止重试，向用户报告已试内容 | 继续但记录概率 |

执行规则：

1. `tier: "proceed"`（0.5~0.85）→ 执行该动作，但在推理中记录概率。
2. **降级**：CLI 非零退出 / stderr 报错 / 超 30s → 一律回退到下方规则仲裁表，不得阻塞任务、不二次重试。
3. `request`/`signals` 禁止携带密钥、token、内网地址等敏感信息。
4. JEV 判定与规则仲裁表冲突时，以更保守者为准（该问则问、该停则停）。
5. 不为显然行为调用：单文件读写、用户明确指令、obvious 工具选择（read_file vs bash）。

## Skill 触发仲裁表（信号分级，命中即止）

自上而下逐条检查，命中即加载对应 skill，不再继续匹配；冲突时按表序裁决。

| # | 信号（从上到下判定） | 首选 skill | 仲裁说明 |
|---|---------------------|-----------|---------|
| 1 | 有具体错误文本/错误码/堆栈/日志指纹 | systematic-debugging | **压制 brainstorming**——先复现诊断，方案探索在修复之后 |
| 2 | 任务要求"设计/选型/架构评估/重构方案" | architect-thinking | 先于 writing-plans（先定方向再写计划） |
| 3 | 方案已定的多文件实现 | writing-plans → executing-plans | 不触发 brainstorming |
| 4 | 需要多个独立子任务并行 | dispatching-parallel-agents | 派发时遵守模型路由规则 |
| 5 | 声称"完成/提交/交付"之前 | verification-before-completion | 强制，任何情况下不可跳过 |
| 6 | 代码审查/diff/PR review | code-reviewer + code_review 工具 | 双重验证 |
| 7 | 纯文档/图片/发布类，无代码信号 | 对应 baoyu-* / humanizer-zh | 弱信号：仅用户显式要求时触发，不自动加载 |
| 8 | 均不命中 | 无 | 正常流程，不加载 skill |
