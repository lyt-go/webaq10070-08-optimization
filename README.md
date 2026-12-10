# 构建溯源审查台

登记构建产物溯源，核对编译版本中的依赖列表与签名摘要。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 构建产物 | `artifact` | 构建产物 | 产物路径、编译版本、签名摘要 |
| 依赖清单 | `dep` | 依赖清单 | 包名、安装版本、许可类型 |
| 锁定文件 | `lock` | 锁定文件 | 文件路径、锁定算法、锁定版本 |
| 许可证审计 | `license` | 许可证审计 | 许可名称、使用范围、合规判定 |
| 漏洞记录 | `vuln` | 漏洞记录 | 漏洞编号、受影响包、严重等级 |
| 补丁管理 | `patch` | 补丁管理 | 补丁编号、目标版本、应用时刻 |
| 构建配置 | `config` | 构建配置 | 配置键、配置值、生效环境 |
| 流水线记录 | `pipeline` | 流水线记录 | 运行编号、触发人、执行时长 |
| 签名验证 | `sign` | 签名验证 | 签名对象、签名算法、验证结果 |
| 环境变量 | `env_var` | 环境变量 | 变量键、脱敏值、注入方式 |
| 镜像层 | `docker` | 镜像层 | 层摘要、创建指令、层体积 |
| 构建缓存 | `cache2` | 构建缓存 | 缓存键、命中次数、失效规则 |
| 回滚记录 | `rollback` | 回滚记录 | 回滚版本、原版本号、回滚原因 |
| 构建标签 | `tag` | 构建标签 | 标签名称、绑定提交、创建时刻 |
| 构建监控 | `monitor` | 构建监控 | 监控项、阈值、当前值 |
| 审计日志 | `audit` | 审计日志 | 操作人、操作名称、操作时刻 |
| 密钥扫描 | `secrets` | 密钥扫描 | 扫描对象、命中规则、处理方式 |
| 部署验证 | `deploy` | 部署验证 | 部署环境、验证脚本、通过标记 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `build-trace-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 签名验证批量撤回（可恢复任务）

签名验证模块的批量撤回由 `frontend/src/api/batch-rollback.ts` 驱动，与其它模块的
同步批量撤回分开，解决大批量撤回时主线程被反复落盘卡住、进度不可见、离开页面无法
续办的问题：

- **受理范围冻结**：在列表勾选「已确认」记录发起撤回，批次快照（独立 localStorage key
  `build-trace-desk:batch-jobs`）立即冻结这批 id。之后筛选、滚动、切到其它模块，
  甚至另一个窗口又确认了同产物的新验证，都不会改变本批受理范围。
- **分块合并落盘 + 实时进度**：每条撤回只改内存，每 25 条合并写一次盘，分块间让出
  主线程（见 `data/local-store.ts` 的写入合并与 `notifyChange` 订阅）。页面顶部进度条
  与任务面板随分块推进刷新，处理期间可随时切换模块核对构建产物。
- **可恢复续办**：撤回途中离开页面（`pagehide` 自动暂停）或出现部分失败，任务以
  `paused/failed` 持久化。再打开签名页可一键续办，只处理未经实际撤回（非 `succeeded`
  且当前仍为「已确认」）的记录；已撤回的记录靠状态幂等兜底，绝不重复处理。
- **新旧证据区分**：每条实际撤回的记录写入 `撤回批次`（批次号）与 `撤回时刻`。
  部署验证模块顶部的证据面板（`components/DeployEvidencePanel.vue` +
  `domain/sign.ts` 的 `buildDeployEvidence`）按签名对象聚合，带批次号的撤回旧证据
  不计入核验资格，随后独立确认、不带批次号的新证据继续按原资格呈现。
- **结果可查回**：撤回完成 / 部分失败都写入审计日志模块（操作名称「批量撤回完成 /
  批量撤回部分失败」），失败原因、逐事件日志与每条结果保留在任务面板，可展开核对。

集成验证在 `frontend/tests/`，用 esbuild 打包真实模块、以 localStorage/window mock
在 Node 中运行：

```bash
cd frontend
npm run test:batch
```

