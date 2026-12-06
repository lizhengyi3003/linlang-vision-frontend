# 临澜港 · 视觉分析台前端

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

`cloudflare/` 与 `.github/workflows/deploy.yml` 由部署负责人独立维护。前端导出和构建不得覆盖这些文件。

## 同源运行契约

前端按站点根路径部署，使用 hash 路由，如 `/#/records`，无需把所有未知路径回退到 `index.html`。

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

构建工作流名称固定为 **Frontend CI**。受信的 main push、同仓库面向 main 的 PR 以及 main 上手动触发会执行锁定安装、20 项针对性测试与类型检查/构建；fork PR 不执行本工作流。第三方 Actions 均固定到完整 commit SHA。

全部检查成功后上传 `dist/`，制品名称固定为 **frontend-dist**，保留 **7 天**。制品根包含 `index.html` 和 `assets/`，不包含后端、模型、凭据或 `node_modules`。

部署工作流由部署负责人编写，须独立验证本仓库、main、成功结论和确切 `head_sha`，仅使用相应 CI run 的制品；PR 产生的成功制品不构成生产发布授权。构建 CI 不使用生产 Secrets，也不包含发布步骤。

## 当前验证范围

本地 `node:test` 通过 fake fetch、时钟、SSE/WS、MediaStream 和 Vue renderer/SSR 检查离线状态、认证分型、取消/迟到响应、恢复顺序、无写入重放、预览限频与模板提示。它们不替代真实 Cloudflare Tunnel、Cookie/Origin、长聊天、上传、HOME 关机恢复及浏览器摄像头的端到端验收。

导出基线来自原项目 `frontend/`，保留原锁文件与依赖版本；原训练平台仓库及其未提交改动仍单独保留。前端离线改动 7 个源码文件加测试的 SHA256 聚合基线为 `b5c0909f53fa6765288ca2e76abe55e4dcbc24db09220a9d702f1268734fd8ac`。
