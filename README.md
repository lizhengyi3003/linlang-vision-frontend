# 临澜港 · 视觉分析台前端

## 新版服务端界面镜像

`server-ui/` 保存训练提交 `e7fc07cc7795b5464ea2d43d340ee2a50d637899` 的新版 Jinja2 / Bootstrap 界面；逐文件来源、Git blob 和 SHA256 见 [server-ui/SOURCE.json](server-ui/SOURCE.json)。`app/static/` 对应 `server-ui/static/`，`app/templates/` 对应 `server-ui/templates/`。

新版页面由[个人后端仓库](https://github.com/lizhengyi3003/linlang-vision-backend)中的 `app` 渲染和提供 `/static/` 资源。本目录用于前端源码镜像与对照，不是可直接打开的静态 HTML，也不进入 Vite 的 `dist/`。上线时由部署入口将页面、`/api/auth/*` 等业务接口及 WebSocket 路由转发到该后端；会话、权限、页面上下文和 WebSocket 配置由后端提供，不能用旧 Vue 的 `/api/me` 或 hash 路由替代。

原 `src/`、测试和 Vite 构建完整保留。以下 Vue 构建、离线壳与请求预算说明针对原有 Vue 应用；不表示新版服务端页面已经切流或自动继承这些行为。实际生产版本和验证结果由部署交付记录确定。

Vue 3、TypeScript 和 Vite 构建的单页应用，包含实时总览、识别档案、告警复核、分析智能体与权限管理界面。此仓库保存前端源码、离线恢复测试和构建 CI。

业务 API、SQLite 数据、参考图片、模型、DSH 运行时和模型密钥由独立后端维护。浏览器无需配置模型 API 密钥或 Cloudflare 发布凭据。

## 本地检查与构建

使用 Node.js 24 和随附 npm，在仓库根目录运行：

```sh
npm ci
node --test tests/offline.test.mjs
npm run build
```

`npm ci` 按 `package-lock.json` 安装现有锁定版本。`npm run build` 先执行 `vue-tsc --noEmit`，再生成 `dist/`；也可单独运行 `npm run check`。

`npm run dev` 启动 Vite 开发服务器。当前 Vite 配置没有 API 代理；完整联调需由本地同源入口将业务与状态路径转发到对应服务。仅启动静态前端时，页面会展示状态未确认的登录壳，不会假定后端在线。摄像头需要 HTTPS 或浏览器允许的本机安全上下文。

## 目录

```text
src/                 页面、请求层、摄像头采集与样式
tests/offline.test.mjs  离线、认证、取消、恢复及预览限频测试
.github/workflows/ci.yml  构建测试与制品接口
```

`cloudflare/` 与 `.github/workflows/deploy.yml` 保存网关、发布门禁与工作流，由部署负责人维护。前端导出和构建不得覆盖这些文件。

## 同源运行契约

前端按站点根路径部署，使用 hash 路由，如 `/#records`，无需把所有未知路径回退到 `index.html`。

| 路径 | 用途与入口要求 |
| --- | --- |
| `/`、`/index.html` | 独立于 HOME 的静态页面，HOME 关闭时仍可首次打开 |
| `/assets/*` | 构建静态资源；缺失文件返回 404，不回退到 HTML |
| `/_service/status` | 独立云端状态端点，不依赖登录；禁用公共缓存的过期状态 |
| `/api/*` | 同源后端 API；保留状态码、JSON 错误与鉴权 Cookie，不进入 SPA 回退 |
| `/api/events/live` | 实时状态 SSE；透传流、禁止响应缓冲 |
| `/ws/*` | 摄像头采集 WebSocket；保留 Upgrade、Cookie 和 Origin 校验 |

身份由同源会话 Cookie 和服务端权限判定。生产入口负责 HTTPS、Cookie 安全属性、精确 Origin、WSS/CSP 和源站身份隔离。私有 API、档案图片、附件与会话数据不得作为公共 CDN 缓存；静态壳也不包含用户数据。

状态接口 `GET /_service/status` 返回：

```ts
{
  site: 'online',
  home: 'reachable' | 'unreachable' | 'unknown',
  api: 'ready' | 'unavailable' | 'unknown',
  models: {
    face: 'ready' | 'loading' | 'error' | 'unknown',
    object: 'ready' | 'loading' | 'error' | 'unknown'
  },
  camera: 'online' | 'offline' | 'unknown',
  checked_at: number | null, // Unix 秒
  age_ms: number | null,
  stale: boolean
}
```

状态过期、格式错误或探测失败按 `unknown` 处理，不能仅凭一次超时判定 HOME 关机。活动页面通常每 10 秒探测；失败退避至 60 秒，隐藏时每 60 秒探测。点击重新检测、网络恢复和重新可见共用单飞探测与短时去重。

入口错误使用 `{ code, detail }`。`HOME_UNAVAILABLE`、`GATEWAY_TIMEOUT`、`ORIGIN_AUTH_ERROR` 等明确错误触发状态复核；普通模型 503 不泛化为 HOME 离线。非 JSON 的 WAF/平台错误显示可读提示，不渲染服务端 HTML。

## 离线与恢复行为

- 初始页面和服务面板独立于 `/api/me`。认证分为待确认、已登录、未登录和无权限；只有 401 清除认证，403/503 保留待核验旧身份并阻止业务操作。
- 恢复后先单次核验 `/api/me`，刷新当前页面 GET 与实时快照，再建立一个 SSE。旧请求取消并通过 generation 防止迟到响应覆盖。
- 离线暂停业务轮询及 SSE/WS，并释放摄像头。恢复后摄像头由用户手动开启；页面重新可见时先核验权限。
- 可见页面预览最多每秒取一帧；隐藏时暂停非必要预览。原采集发送间隔仍为 200ms，页面单纯隐藏不会强行中断已在进行的采集。
- 列表或详情失败保留上次内容并标记待刷新；未加载与空列表区分，不伪造零条结果或实时指标。
- 写入没有自动重试、排队或恢复重放。超时/取消且服务端结果不明时提示先查询，避免重复建档、上传或聊天。
- 离线退出立即清屏并锁定本机界面，只保存本地锁定标志；明确提示尚未确认服务端注销，恢复不会自动使用旧 Cookie 解锁。

| 请求类型 | 前端等待上限 |
| --- | --- |
| 默认请求 / GET | 15 秒 |
| 独立状态探测 | 8 秒 |
| 聊天与智能体连接测试 | 115 秒 |
| FormData 上传 | 120 秒 |

这些是客户端取消等待预算，不保证后端已终止写入。真实 DSH 原生 90 秒、Python 读取 95 秒及异常清理额外最多 3 秒，也不是公网端到端硬上限。公网模式不允许的连接类型由后端返回 422；前端保留可读原文。

上传按接口返回的 `batch_limit` 分组，当前后端契约为每批最多 5 张、单图最多 10 MiB、实际请求总量最多 64 MiB。前端另外预留 multipart 开销，服务端和入口仍须各自执行真实字节上限。批次失败立即停止，显示已确认成功的部分，不自动继续或重放。

## CI 与发布交接

构建工作流名称固定为 **Frontend CI**。受信的 main push、同仓库面向 main 的 PR 以及 main 上手动触发会执行锁定安装、离线恢复、发布安全测试与类型检查/构建；fork PR 不执行本工作流。第三方 Actions 均固定到完整 commit SHA。

全部检查成功后上传 `dist/`，制品名称固定为 **frontend-dist**，保留 **7 天**。制品根包含 `index.html` 和 `assets/`，不包含后端、模型、凭据或 `node_modules`。

发布链为用户自有 `lizhengyi3003/linlang-vision-frontend` 的 **Frontend CI → Deploy Cloudflare**。部署工作流独立验证本仓库、main、成功结论和确切 `head_sha`，仅消费对应成功 CI run 的 `frontend-dist` 制品；PR 产生的成功制品不构成生产发布授权。构建 CI 不使用生产 Secrets，也不包含发布步骤。

当前 main 的 Deploy Cloudflare **仅上传未部署的候选 version**：绑定源 dist 的完整 attempt、artifact digest 和文件树，再由本机受信控制器完成原生核对、可见 Edge 检查与人工确认。绿色准备 job 不代表生产已切流或已健康。真正提升只能由受信操作员按门禁说明，在独立干净 checkout 的交互终端与正常可见 Edge 中确认；候选必须仍对应当前 main，且未超过 24 小时有效期。不要用合并、重新触发工作流或绿色 CI 代替人工提升确认。共享 BFM 保持原状，challenge 一律不能作为成功。完整操作及故障边界见 [发布门禁说明](cloudflare/RELEASE_GATE.md)。

前后端仓库已于 2026-12-06 完成用户自有 **public** 可见性设置（后端为 `lizhengyi3003/linlang-vision-backend`）。旧训练平台仓库仅作保留来源，不参与推送或 Cloudflare 构建。根据部署负责人交接，实际发布使用 GitHub Actions，Cloudflare 原生 Workers Builds 连接为 `[]`，无训练仓库关联，也没有第二条原生 Git 自动发布入口。本次文档任务不变更仓库可见性或部署关联。

前端部署仅使用 GitHub Secret `CLOUDFLARE_API_TOKEN`，权限限定为指定 Cloudflare 账户的 **Workers Scripts Write**；GitHub vars 为 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKER_NAME`、`PUBLIC_SITE_URL`。此发布身份到期日为 **2027-12-06**，应在到期前轮换。不向此工作流放入模型 API key、Access service token 值、DNS 或账单权限。

以下是部署负责人提供的 2026-12-06 **历史**成功记录，保留用于追溯，不代表当前在服版本。当前生产源码须由部署负责人从原生 deployment/version、release 标记和发布回执核对，不能按仓库 main、候选或下表推定：

| 项目 | 已交接标识 |
| --- | --- |
| 当时已验收在服源码 SHA | `eeb63ba6bbc181096cdb24abc0fd1eb4b149e8ea` |
| Frontend CI run | `47629548083`，success |
| Deploy Cloudflare run | `47629585033`，success |
| GitHub 构建制品 | `frontend-dist`，195270 字节；HTML 经 LF 归一化 |
| 构建 JS SHA256 | `ae751f62614a9d41b9526866a0c15d3395de35f0eca351a1aec08f21c71b1312` |
| Cloudflare version | `8959388b-1e16-4f0c-8b20-3c730195971d` |

当前已核实套餐为 **Workers Free**，动态调用限额 **100000 次／UTC 日**由账户内项目共享，不是 Class 独享预算。静态资源使用 Workers Static Assets 原生直出，避免全站先运行 Worker；首期不新增 Durable Objects、R2、D1、KV 或 Queues 等运行依赖。既有账户资源不因本项目自动迁移、删除或新购额度。

## 隔离的离线登录浏览器 QA

`cloudflare/browser-offline-smoke.cjs` 可复用已安装的 Playwright，以全新 Edge profile 检查离线界面。`QA_SCENARIO=login` 只执行新增的虚构账号登录提交测试；`shell` 保留已有 root/hash 打开场景，`all` 为两者（默认）。

本地制品模式示例（PowerShell；先按上文构建 `dist/`，替换模块路径占位符，不要求其他项目的 checkout）：

```powershell
# 若 @playwright/test 不在正常模块搜索路径，指定本机已安装模块的绝对路径。
$env:QA_PLAYWRIGHT_MODULE = '<已安装的 @playwright/test 模块绝对路径>'
$env:QA_DIST = (Resolve-Path './dist').Path
$env:QA_OUTPUT = Join-Path $env:TEMP 'linlang-vision-browser-qa'
$env:QA_SCENARIO = 'login'
Remove-Item Env:QA_URL -ErrorAction SilentlyContinue
node cloudflare/browser-offline-smoke.cjs
```

公开静态入口模式仍只验证隔离模拟下的静态资源和离线界面；URL 必须是无凭据、无路径/query/hash 的 HTTP(S) origin：

```powershell
$env:QA_URL = 'https://vision.feichuan.ltd'
node cloudflare/browser-offline-smoke.cjs
```

`QA_URL` 模式只在该新浏览器上下文模拟 `/_service/status` 为 HOME 不可达、`/api` 为 503；业务请求即使意外发起也会被拦截，WebSocket 被隔离且摄像头调用被拒绝，不向真实 HOME 提交账号或模型请求。测试只填脚本内的虚构凭据，检查可见的 `role=alert` 不可达提示、登录壳继续可见、零业务请求/写入、零摄像头/WS 尝试和零未捕获页面异常。报告与截图写到 `QA_OUTPUT`，明确标记 `simulationOnly: true` 和 `realHomeShutdownTested: false`。

2026-12-06 新增登录场景已分别在上述 GitHub 制品的本地模式、`QA_URL` 指向独立本地静态 fixture 的模式通过：不可达 `role=alert` 可见，业务请求/写入、WS/摄像头尝试、页面异常均为 0。URL 模式的 fixture 另外确认只收到 3 个静态请求，未收到状态/API/WS 请求。两次均使用全新 Edge profile，仅运行 `login` 场景；这些历史 fixture 结果不证明公网入口、真实 HOME 关机或公网长链路通过。后续每份 QA 结果仍须绑定实际制品或源码 SHA，不能跨版本沿用。

## 当前验证范围

本地 `node:test` 通过 fake fetch、时钟、SSE/WS、MediaStream 和 Vue renderer/SSR 检查离线状态、认证分型、取消/迟到响应、恢复顺序、无写入重放、预览限频与模板提示。当前 main 也包含账号本地筛选及当前账号禁自停用、聊天 Enter/Shift+Enter 与 IME 守卫、采集中显式切换设备的源码及合成回归；合成媒体测试不代表真实双设备或虚拟摄像头已验收。这些检查不替代真实 Cloudflare Tunnel、Cookie/Origin、长聊天、上传、HOME 关机恢复及浏览器摄像头的端到端验收。

前后端源码与数据库必须按匹配版本交付。后端人员分类合同或 `0004` 已合入，不代表前端分类 UI 已合入、HOME 已迁移或公网功能已上线；单独的 PR、CI、候选与生产验收应分别记录。本 README 不声明 V1.1 全部需求完成。

导出基线来自原项目 `frontend/`，保留原锁文件与依赖版本；原训练平台仓库及其未提交改动仍单独保留。前端离线改动 7 个源码文件加测试的 SHA256 聚合基线为 `b5c0909f53fa6765288ca2e76abe55e4dcbc24db09220a9d702f1268734fd8ac`。


## 项目维护

[开发与自动化约定](docs/DEVELOPMENT.md) · [项目导航](https://github.com/lizhengyi3003)
