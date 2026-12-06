# 保留 Bot Fight Mode 的前端发布门禁

本流程不修改整个 zone 的 BFM、WAF、DNS、HOME 服务或模型。没有浏览器 Cookie 输入、公开确认接口、挑战求解器、TLS 例外或自动改代理功能。

## 两个阶段

1. **GitHub 构建与准备候选**：Frontend CI 的 main 构建生成 frontend-dist，并在制品内加入仅供验证的 _class-build.json。Deploy Cloudflare 工作流名称保留，但职责变成上传未部署的 Cloudflare version。此阶段绝不创建 deployment，不切换生产流量。
2. **本机人工提升**：受信操作员在独立、干净且 HEAD 等于候选源码 SHA 的自有仓库 checkout 中运行 promote.mjs。它先读取 GitHub 的确切成功准备 run/attempt 和源 CI，再验证原生版本、配置及在服基线。先用正常可见 Edge 检查旧站可达，之后才切候选流量；浏览器检查与操作员确认都通过，最后再次核对 main、原生部署归属与配置，才记为 verified。

绿色的准备 job 只代表 prepared-awaiting-browser，不代表生产网站已验证。没有人工确认就没有成功的生产发布记录。

## 来源与制品约束

- 唯一源码仓：lizhengyi3003/linlang-vision-frontend，repository ID 1485550298。
- Frontend CI：workflow ID 442817104，路径 .github/workflows/ci.yml。
- 准备流程：workflow ID 442817106，路径 .github/workflows/deploy.yml。
- 源 CI 必须是本仓 main 的成功 push 或 main 手动运行；PR、fork、失败、过期及旧 attempt 不得提升。
- 准备流程分别记录 controller SHA 与源 SHA。本版要求二者一致；如果 main 已前进，重新为当前 main 构建，不借用旧工作流推进新源码。
- 源 dist 绑定 run ID、attempt、workflow ID、artifact ID、API ZIP SHA256 和文件树 SHA256。下载 ZIP 在内存中先验 digest，再做路径、符号链接、数量、解压字节、CRC 和构建 stamp 检查，最后只写入全新 dist 目录。
- 本项目源码制品预算为 256 个文件、解压总量 32 MiB、单文件 25 MiB。这是本流程的额外保护预算，不是套餐额度声明。
- _class-build.json 不部署成网站资产。固定 _headers 与网关命名空间仍由发布代码控制。
- 候选制品名包含完整 SHA、准备 run ID 和 attempt；再次从 GitHub API 验证其 digest，而非使用 latest、任意 JSON 文件或不明来源的本机构建。
- 候选最长有效 24 小时，同时仍须是当前 main；7 天 artifact 保留期不延长候选有效期。

## 原生版本与密钥边界

Cloudflare version 与 deployment 是不同对象。候选上传后还未服务流量；原在服 deployment 的完整百分比列表与各 version 的 release binding 作为回退基线。

当前 Scripts API 的 secret 继承来自最新上传版本，可能不是在服版本。本流程记录这个 inheritance source，检查上传前后版本序号连续，防止在资产上传期间插入另一版本；再用 latest version ID 与去除 secret 值的 settings fingerprint 拒绝准备后发生的版本或相关配置变更。人工确认前后也重复检查。

secret 名称检查不是 secret 值相等的证明。流程不会读取、导出或比较 secret 值；如果此前已存在未经确认的非在服版本或 secret 变更，操作员须核实候选记录的 inheritance source，不得宣称与旧在服值必然相同。遇不兼容回退明确失败，不使用 force。

prepare-only 是受信 main 代码约束，不是 Cloudflare 权限隔离。现有账户级 Workers Scripts Write 身份仍有创建 deployment 的能力，也不是单 Worker 权限。本包不更改其权限或扩大其作用域；不把这些凭据用于 PR job。

## 正常浏览器检查

本机控制器使用已安装的正常可见 Edge 和全新临时浏览器上下文，禁止 Service Worker。它不设置 UA、指纹、代理、证书例外、已有 profile 或存储状态，不读取 Cookie，也不把浏览器状态传给 GitHub。

仅访问正式同源静态文件及公开 /_service/status；业务 API、写请求和其他 origin 的请求被阻止。检查：

- 首页必须 200、HTML、完整匹配 X-Class-Release、存在 CSP、没有重定向。
- Vue 必须实际挂载到 #app，关键 JS/CSS 必须成功加载且没有脚本错误。
- 状态必须 200、真实 JSON、最多 4096 字节，符合现有完整 schema。
- 任意 cf-mitigated: challenge 都立即失败，不等待通过挑战后将它算成功。
- HOME 不可达、模型未就绪及 stale 状态仍是合法网站状态；此门禁不声称验证了 GPU 或业务功能。
- 首轮机器检查后，操作员须在终端核对 SHA、candidate version、准备 artifact digest 和当前 deployment ID，再查看可见页面并输入 CONFIRM 加完整 SHA。随后重新取页面与状态，避免确认过期画面。

这是一项受信操作员的人工确认，不是浏览器远程证明，也不能保证所有网络、地区或其他用户路径都可用。

## 操作步骤

本包首次仍须先完成代码 review 与合并，再让新的 main CI 和准备 job 成功；旧协议的成功制品不能替代新协议验收。不要在功能分支的混合 WIP 中构建或发布。

1. 记录成功的准备 run ID、源码 SHA、候选 version、完整回退基线与 artifact digest。
2. 使用该 SHA 的独立干净 checkout。不要移动另一个功能 worktree 的分支。
3. 在受信本机交互终端中，从批准的凭据保管方式设置下列进程环境变量。不要把真实 token 写进命令历史、README、普通报告或 Git。

| 环境变量 | 用途 |
| --- | --- |
| PREPARED_RUN_ID | 精确成功准备 run ID |
| GH_TOKEN | 本仓 Actions/Contents 只读凭据 |
| CLOUDFLARE_API_TOKEN | Class 独立发布身份 |
| CLOUDFLARE_ACCOUNT_ID | 已批准的账户 ID |
| CLOUDFLARE_WORKER_NAME | class-vision-edge |
| PUBLIC_SITE_URL | https://vision.feichuan.ltd |
| BROWSER_PLAYWRIGHT_MODULE | 已批准的现有 Playwright 模块路径；未设置时从本机正常 Node 模块位置查找 |

4. 运行 node cloudflare/promote.mjs。控制器拒绝 CI、非交互终端、脏工作树、错误 origin remote 和不同 HEAD。浏览器子进程仅继承系统所需环境变量，不继承部署 token。
5. 只有看见正确页面而非挑战/错误页时才输入指定确认文字。不要在该检查窗口中登录、发布摄像头或进行业务写入。
6. 查看控制器最后的 verified 或明确错误，以及本机 ClassVision/release-control 中的脱敏 JSONL 回执。退出后清除本次进程环境中的 token。

普通 Windows 路径为 LOCALAPPDATA/ClassVision/release-control。回执只含版本、SHA、摘要和状态，不保存登录密码、API key、Cookie、HTML 或响应体。遇遗留 lock 先检查是否还有发布进程，不自动超时抢锁。

## 失败和回退

浏览器不支持、基线已变、main 已前进、制品损坏或旧站无法检查，均在切流前失败。切流后检查失败、拒绝确认、超时或配置变化，只有当前 deployment ID、独有 candidate version 和 marker 仍属于本次时，才恢复原百分比列表。其他发布者接管时拒绝覆盖。

原生恢复与恢复后的浏览器可达性分别记录。恢复后的浏览器检查不再要求人工重新批准旧版，也不退回受 BFM 阻断的 Node 公网探测。恢复成功仍保留本次发布为失败。

本机串行锁与写前归属检查不是 Cloudflare 原子 CAS；其他机器或控制台写入仍有检查到写入之间的竞态。SIGKILL、断电、整机休眠或浏览器/控制器被强杀不保证自动执行回退：保留 activation-attempt/native-active 日志、停止新提升，由唯一发布者核实原生归属后恢复。不得盲目重放或强制覆盖。

## 官方语义依据

- [Cloudflare versions 与 deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)
- [版本上传、strict 与 inherit 来源](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/)
- [Challenge 响应检测](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)
- [GitHub artifacts 元数据、摘要和下载](https://docs.github.com/en/rest/actions/artifacts)
