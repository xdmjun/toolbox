# 模型路由规则（子 agent 派发时执行）

> 模型与配额随平台变化，按当前可用模型清单适配；本表为派发时的默认映射。

## 三档模型

| 档位 | 模型 | 用途 | 配额池 |
|------|------|------|--------|
| 战略档 | glm-5.2 | hard worker、架构决策、审查/验证、难 bug | Sensenova（共享 key） |
| 工作档 | kimi-k3 | 常规写代码 worker、多文件重构 | Sensenova（共享 key） |
| 轻量档 | sensenova-6.8-flash-lite | explore 只读调研、机械提取、批量摘要 | Sensenova（共享 key） |
| 免费补充档 | minimax-m3:free / openrouter-glm-5.2:free | 非实时后台批量任务（RPM 低，不进关键路径） | OpenRouter |
| 平台档 | AtomGit qwen3.8-27b | vision 预处理、平台内任务 | AtomGit |

## 派发映射（task 工具的 difficulty / model 参数）

| 子任务类型 | difficulty | model 参数 |
|-----------|-----------|-----------|
| 只读探索/定位/搜索 | simple | sensenova-6.8-flash-lite |
| 常规写代码 | simple | kimi-k3 或 glm-5.2 |
| 复杂架构/难 bug/审查验证 | hard | glm-5.2 |
| 批量机械处理（后台） | simple | minimax-m3:free 或 openrouter-glm-5.2:free |

## 并发按配额池规划（不按模型数）

Sensenova 三模型共享一个 API key，配额合并计算。总并发上限 6 的合理拆分：Sensenova 池 2-3 路 + OpenRouter 1-2 路 + AtomGit 1 路。派发前确认目标池未超限，超限则降级到空闲池或串行。
