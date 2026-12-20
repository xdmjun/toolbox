# Git 协作规范（commit / push 前读）

## 1. 提交前必须验证通过

commit 前必须运行 `cargo check` / `pnpm build` 等确保编译/类型检查通过，**不得提交编译失败的代码**。

## 2. 提交信息适中详细

描述本次改动的意图，**既不过于简单也不过于冗长**，让其他人能看懂改动原因和影响范围。

好示例：`fix(ssh): 修复超时断开时未清理会话资源导致端口泄漏的问题`
差示例：`fix bug` / `update` / `改代码`

### 提交信息前缀格式（Conventional Commits）

统一使用 `<type>[(scope)]: <描述>` 格式，描述部分用中文，遵循上述"适中详细"原则。

| type | 含义 | 示例 |
|------|------|------|
| feat | 新功能 | `feat(auth): 新增扫码登录` |
| fix | Bug 修复 | `fix(ssh): 修复超时断开时端口泄漏` |
| docs | 文档变更 | `docs: 补充部署说明` |
| style | 格式调整（不影响逻辑） | `style: 统一缩进为 4 空格` |
| refactor | 重构（既非新功能也非修复） | `refactor: 抽取公共校验逻辑` |
| perf | 性能优化 | `perf: 缓存用户列表减少 DB 查询` |
| test | 测试相关 | `test: 补充登录接口用例` |
| build | 构建系统 / 依赖变更 | `build: 升级 django 至 4.2` |
| ci | CI 配置变更 | `ci: 增加 lint 检查步骤` |
| chore | 其他杂项（工具、配置、脚本） | `chore: 更新 .gitignore` |
| revert | 回滚提交 | `revert: 回滚用户列表分页改动` |

规则：
- `scope`（括号内，可选）：标明影响模块，如 `fix(ssh)`、`feat(auth)`
- 破坏性变更：type 后加 `!`（如 `feat!: ...`），或在 footer 注明 `BREAKING CHANGE: ...`
- 描述部分保持"适中详细"：一句话说清改动意图，不堆砌前缀、不省略描述

## 3. 用户主动要求时直接提交

当用户明确说 `提交XXX` 或 `commit XXX` 时，**无需再次确认**，直接生成合适的描述执行 `git commit`。描述需遵循上述"适中详细"原则。

用户未明确要求时，不得擅自 commit / push，先展示改动和提交信息。

## 4. 原子化提交

每次提交只做一件事（一个功能 / 一个 Bug 修复 / 一个重构），不混入无关改动。

## 5. 不提交敏感信息

密码、Token、密钥、证书等**绝对不进 git**，已 .gitignore 的确认不漏。

## 6. 不提交构建产物

`target/`、`dist/`、`node_modules/`、`*.log` 等不提交。

## 7. 不强制推送到共享分支

不允许 `git push --force` 到 `main`/`master` 或他人正在使用的分支。
