# vision.feichuan.ltd 自动发布与回退

向 `main` 推送提交后，`Frontend CI` 运行测试、构建并上传 `frontend-dist`。构建成功后，`Deploy Cloudflare` 自动将同一份产物和同一提交的 Worker 代码发布至 `class-vision-edge`。在 Actions 中查看部署任务的最后一条 JSON 和步骤摘要，`status: verified` 表示本次切流和公网检查均已通过。

## 触发与制品

1. `.github/workflows/deploy.yml` 只接受本仓库 `lizhengyi3003/linlang-vision-frontend`（ID `1485550298`）中 `main` 的成功 `push` 构建。PR、fork、手动 CI 和失败的构建不会触发发布。生产任务串行执行，后来的任务不会取消正在发布的任务。
2. 检出前核对触发事件与 GitHub API 返回的 run ID、attempt、仓库、源分支、工作流 ID `442817104`、路径 `.github/workflows/ci.yml`、提交和当前 `main`。源提交还须匹配部署工作流的 SHA。检出固定提交且不保留 Git 凭据。
3. `stamp-build.mjs verify` 只下载这一轮唯一有效的 `frontend-dist`。校验 ZIP 的 SHA-256、条目路径、解压预算、CRC、`_class-build.json` 来源和文件树摘要后，解到全新的 `dist/`。发布器上传前重算同一摘要。构建标记不会上传到站点。部署任务不重新安装依赖、测试或构建。
4. 最后一步沿用仓库变量 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_WORKER_NAME`、`PUBLIC_SITE_URL` 和已有 Secret `CLOUDFLARE_API_TOKEN`。GitHub 权限只读。Worker 继承已有 `secret_text` 绑定，代码核对绑定名称和类型，不读取或比较密钥值。

## 激活与验证

发布器先记录正在供流的原生 deployment ID、版本、百分比和各版本的 `FRONTEND_RELEASE`。它上传静态资源和新 Worker version，检查继承来源、版本序号、站点、受保护的源站、`server-rendered` 配置和提交标记。切流前再次核对 `main`、最新 version、配置指纹和在服部署。旧任务在切流前发现 `main` 已前进时停止，已上传的版本不接流量。

通过检查后，发布器创建一次指向新版本的 100% deployment，并用独有注记绑定这次操作。创建响应中的 ID 须与独立查询的在服 ID、注记和流量分配匹配。随后对 `https://vision.feichuan.ltd` 发起匿名 GET。正常一轮共 8 个请求。

| 入口 | 通过条件 |
| --- | --- |
| `/` | 同源跳转到 `/login`，或直接返回有效登录页。禁止跟随任意地址 |
| `/login` | 返回 HTML，登录表单、用户名、密码框、提交按钮、静态引用及脚本 nonce 与 CSP 相符 |
| `/static/css/base.css`、`/static/vendor/bootstrap.min.css`、`/static/js/base.js`、`/static/vendor/bootstrap.bundle.min.js` | 逐一返回 200、对应的媒体类型和非空内容，拒绝 HTML 错误页 |
| `/_service/status` | 符合公开状态结构，`site=online`、`home=reachable`、`api=ready`，状态未过期且报告年龄不超过 6 秒 |
| `/api/health` | 后端直接返回 200 和 JSON `status=ok` |

页面和静态资源均须携带本次 `X-Class-Release` 和 `X-Class-App-Profile: server-rendered`。所有探测禁用凭据和自动重定向，拒绝挑战页。单次请求最多 10 秒，每次公网验证共用 25 秒预算，最多 3 轮，间隔 2.5 秒。仅重试只读探测。末次再核对 `main`、最新版本、配置及在服归属。

`server-ui/` 是镜像，真实页面和 `/static/` 来自后端。发布 Worker 不会更新后端应用、模型、服务、数据或 Access 配置。此检查不登录、不运行页面脚本，也不验证摄像头、模型推理或 WebSocket。模型和相机状态允许未就绪。

## 如何判断失败后的流量

| 摘要字段 | 含义 |
| --- | --- |
| `status: skipped` | 提交在切流前已过时，本轮未改变流量 |
| `rollback.status: not-attempted` | 激活请求尚未发出。更早的校验或上传错误也可能没有回退对象 |
| `rollback.status: skipped-not-owner` | 当前流量不归本次操作所有，未发恢复请求 |
| `rollback.status: verified` | 已恢复切流前的完整比例，旧版本绑定、公网检查及末次原生查询均通过。本次发布仍以失败退出 |
| `rollback.status: failed` | 结合 `native_status`、`http_status` 和 `native_recheck_status` 判断。`native_status: restored` 表示已观察到原生流量恢复，公网仍可能不可用 |

激活请求失败或验证失败时，发布器先读取当前部署。只有版本、百分比、唯一注记和已知的 deployment ID 都匹配，才写入一次恢复请求。若激活回执丢失，则凭唯一注记和新版本的完整流量分配确认归属。其他部署接管时停止写入。回退目标取自切流前的实际部署，不能保证当时的后端可用，也不会按上传时间猜测另一个版本。

串行工作流和写前复核无法提供跨发布者的原子锁。若运行器被强制终止、Cloudflare 查询不可用或恢复结果不明，先比对 `rollback-snapshot`、`activation-attempt`、`native-active` 和当前原生部署，避免盲目重放。工作流不更改 DNS、WAF 或 Bot Fight Mode。

旧 `promote.mjs` 与浏览器相关模块保留供历史诊断。自动发布不生成候选制品，不启动浏览器，也不依赖独立聊天、签名或人工确认。旧提升工具具有写入能力，不应作为自动故障重试入口。

## 官方语义依据

- [Cloudflare versions 与 deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)
- [版本上传、strict 与 inherit 来源](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/)
- [Challenge 响应检测](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)
- [GitHub artifacts 元数据、摘要和下载](https://docs.github.com/en/rest/actions/artifacts)
