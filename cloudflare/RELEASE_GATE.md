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
- 首轮机器检查后，操作员须在终端核对单独显示的完整 SHA、candidate version、准备 artifact digest 和当前 deployment ID，再查看可见页面并只输入 `CONFIRM`。无需手输 SHA；随后仍重新取页面与状态，避免确认过期画面。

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

### 日志专用的受信根

正常本机发布进程可显式设置 `CLASS_RELEASE_RECEIPT_BASE`，使回执路径为该根下的 `ClassVision/release-control`。此变量仅供 `createLocalJournal` 选择已有受信根，不修改 `LOCALAPPDATA`、凭据装载路径或 Edge 的正常环境；它不在浏览器环境 allowlist 中。不要用改写 `LOCALAPPDATA` 的方式选择本项目日志目录。

未提供这个变量时，原 `LOCALAPPDATA`／用户默认路径行为保持不变。显式提供时必须是自有数据属性中的非空基本字符串；getter、继承属性、boxed String、Symbol、undefined、控制字符或超长值均拒绝，不隐式转换、不执行钩子、不静默退回默认根。只接受本机绝对规范路径，拒绝相对路径、根目录、dot/dotdot、重复或末尾分隔。Windows 允许将 `/` 规范为 `\`，其余必须已是规范 drive-rooted 路径；拒绝 UNC、device namespace、ADS／非法字符和结尾空格或点。

这个设置不是安全门跳过标志。根必须已经存在，全部祖先 canonical 且无 link/junction，实际 owner/DACL、exclusive 锁、字节预算、短写处理、sync/close/summary 等规则完全沿用。控制器不会创建受信根或自动修 ACL；无效或不合格根在任何候选读取、浏览器或 publisher 启动前停止。根合格后只按原流程建立 `ClassVision/release-control`，并再次实检子目录和文件。目录创建／DACL 设置与实际发布分别取得授权。

操作员可使用自己用户目录下单独批准的 `.class-vision-release`，但实际变量值必须是已经展开的绝对路径。具体本机路径、用户同意及原 helper 的真实 DACL 回读留在本机协调收据，不把某台机器的路径当作通用部署事实。空根目录权限通过不代表新源码 journal 写入、Edge/TTY 或生产切流已验。源码须先独立 review＋当前 head CI；一对真实私有 journal/summary 能力 smoke 也须在此之后使用固定已审源码的正常函数执行。测试夹具不是该能力证明。

日志配置源码变更仍属于 controller 变更：普通合入后使用新 main 的成功 CI 和正常 prepare-only 产生全新 inactive 候选，不把新控制器配给旧 ca2/23718 候选，不复用旧 CONFIRM。实际 Edge、人工确认及切流仍需独立的新用户窗口。

## 人工确认提示与有限诊断

## 独立 agent 审批模式

按项目协调授权，默认模式仍是上面的本机人工确认。独立 agent 模式只有在显式设置 `CLASS_RELEASE_APPROVAL_MODE=independent-agent` 且运行时身份、审核会话和私有回执目录均通过检查时才启用；缺少任一条件立即拒绝。它不把环境变量、测试夹具或旧 `CONFIRM` 输入当成审批。

发布者和审核者必须是不同的 Codex 聊天与进程。审核者在自己的进程内生成一次性 Ed25519 私钥，私钥只留在该进程内；发布者只读取审核者公钥、一次性会话目录和决定文件。请求绑定源 commit SHA、准备 artifact digest、候选 version、当前 deployment、发布 marker、nonce、发布者与审核者身份和有限有效期。决定绑定请求摘要、同一目标、deployment、审核会话、签名以及完整的 root/assets/status/challenge/page-error 检查结果。

审核者先以 GET-only 方式重新核对 main、候选版本、当前 deployment、release binding、settings fingerprint 和必要 secret 名称，再用正常可见 Edge 的全新上下文检查首页、release header、CSP、静态资源、status JSON 及 challenge。确认后再次核对原生 deployment，并且只写入一次签名决定。发布者仍执行自己的浏览器检查、main/native/settings 复核、唯一切流、最后复核和原有 still-owned restore；独立决定不能让发布者跳过这些检查。

请求、决定、取消和 consumed 文件使用现有受信私有根目录、独占创建和有限大小。过期、重放、目标或身份不匹配、审核浏览器 challenge、native 接管、取消、审核失败和签名失败均 fail closed；不会追加 Cloudflare 写请求，也不会自动重试。审核者无法使用发布者的 publisher 函数，发布者无法用自己的浏览器结果伪造审核签名。same-user 本机文件仍是协作信任边界，不宣称能够抵抗管理员或同一用户的操作系统级篡改。

该模式不新增依赖、入口端口、DNS、BFM/WAF、ACL、代理或 Cloudflare 设置，不把 token 或私有回执内容传给 Edge，不读取或保存人工输入。真实 agent 审核必须由独立聊天/进程实际运行并留下脱敏身份、目标和检查证据；纯 mock 和 pass fixture 只能证明协议测试，不能证明生产已批准。

按用户明确要求，人工确认简化为只输入基本字符串 `CONFIRM`，再按一次 Enter。完整 40 位目标 SHA 在终端单独醒目显示，仅供核对，不需要输入或粘贴。当前 main/controller、candidate source/native version 和本次 active deployment 的内部绑定仍在真实提示前后严格核验；关键词简化不允许确认另一个目标。

只在本次仍有效的 `Confirmation keyword` 提示处输入一次 `CONFIRM`；大小写必须完全一致，不加 SHA、空格、代码围栏或其它字符，不先提交空行。旧 `CONFIRM <SHA>` 整行在新契约中拒绝。回到 `PS>` 说明控制器已结束，不能补交已结束的确认。旧 approval、carrier 和历史回执原样保留；未来新窗口的载体提示也必须使用新的关键词说明，不能复用旧载体或旧窗口。

判断是原输入与关键词 `CONFIRM` 的单次精确比较：不 trim、不 Unicode/case 归一化、不清空或跳过缓冲行、不重问；内部绑定仍使用完整 SHA。超时、取消、真正输入异常及 owned restore 语义不变。关键词简化是用户要求的交互变更，不是已证运行时缺陷的修复，也不保证解决某次未被记录的现场输入问题。

`prompted` 是原状态标记，早于 readline 构造；新增 `operator-diagnostic` 进度只标 `interface-initializing`、`question-initialized`、`answer-returned`，异常时为 `input-timeout/input-failed`。`question-initialized` 仅代表同步 `question()` 调用已返回其 Promise，不保证该 Promise 尚未完成，不代表屏幕物理显示或人已看到。所有 elapsed 都是有上限的单调程序间隔，不用于推测按键时刻或操作者意图。

唯一返回行先检查原始基本类型，再生成有限字段：`input_type`、`expected_length:7`、最多 4096 的 `received_length`、`length_capped/scan_complete`，及 `empty/control/non_ascii/outer_whitespace/exact_match` 布尔。只扫描最多 4096 个 UTF-16 code units；若扫描截断，未观察到的 control/non_ascii 省略而非报 false。control 包含 C0、DEL/C1；outer_whitespace 只检查原行首尾的空白标志，不修改原行。elapsed 最多 900000ms（15 分钟）。非字符串不读取 length、转换或其它成员，精确匹配仍失败。

### 独立的 15 分钟人工确认预算

人工确认的单次 question 使用完整 `900000ms`，严格大于 10 分钟，从本机 helper 设置输入超时信号起算；此前初始化、导航和机器核验不扣除这 15 分钟。它不代表物理显示或操作者看到提示的时刻。提示同时显示等待分钟数，只收一次精确关键词 `CONFIRM`；不跳空行、不重问、不自动确认，完整 SHA 仅显示并参与内部核验。

机器检查仍是短预算。默认准备检查最多 90 秒、人工输入最多 900 秒、确认后新页面和状态检查最多 90 秒；单个 promotion 浏览器核验的总上限在开始时固定为这三项之和，即 1080 秒（18 分钟），不随重试或阶段切换重新累计。导航、响应读取和状态请求保留原来的短超时，不因为人工等待而放大到 15 分钟。preflight 和 rollback 不进入人工阶段，仍只有原机器检查预算。发布器其它网络请求和恢复流程的既有限额不变；18 分钟不是整个操作系统进程/全部回退的端到端硬上限。

人工超时仍由真实输入 helper 的 abort 状态标为 `input_timeout`，与当前机器检查 deadline 是否耗尽分开；拒绝、取消和错误继续原归属保护下的失败恢复。长时间人工查看后必须重新验证页面/状态和最后的原生归属，不能用等待前的画面直接完成发布。此源码变更须独立 review、成功 main CI 和全新 inactive candidate，再取得新的真实窗口；旧 670/9e 窗口、candidate baseline 和 CONFIRM 均不能复用。

诊断只按有界自有数据槽投影到新的基本值对象，不执行访问器、Proxy trap、toJSON 或转换钩子，不保存原文、片段、hash、任意输入键、异常 message/stack。stdout 只在 helper 完成原 finally 关闭尝试后打印同样重新投影的最终诊断，不在 question 等待期间打印；关闭失败仍保留原异常语义；私有 journal 保留各阶段，summary 的可选 `confirmation_diagnostic` 保存最后一条安全投影。缺诊断不覆盖 primary；真正回执 I/O/输出故障沿既有 evidence-incomplete 约定处理，不增加 CF 动作或重试。RECEIPT_LIMITS、终态保留、TTY/Edge/challenge、原生归属和所有 0/1/2 POST 路径不变。观察者仅是同步受信 JS 观测接口，任意 thenable 不被读取或吸收；普通原生 Promise 的拒绝作有界收口，不是 CLI 配置入口。

这是控制器源码变更；source review、exact-head CI、普通合入后的 main CI 与全新 inactive candidate 必须分别完成。既往窗口、旧候选或旧 CONFIRM 不可复用，实际切流仍须新的具体人类窗口及本人最终确认。

## 持久失败回执与退出契约

`promoteLocal()` 的 import 调用和 CLI 使用同一生命周期。在读取候选、核工作树或加载浏览器模块之前，先建立私有日志及串行锁并同步初始记录；候选读取失败也走失败记录和关闭流程。返回/抛错前同步日志，关闭文件并尝试写入独立的 `.jsonl.result.json` 摘要。不能把控制台最后一行当成唯一证据。

摘要将两件事分开：

| 字段/结果 | 含义及操作约束 |
| --- | --- |
| `publication_status` | `verified`、`failed`、`not-attempted`、`skipped` 或 `unknown`；不由退出码猜测 |
| `receipt_status` | `complete` 或 `incomplete`，与网站是否已切流独立 |
| `published-verified` | 本次发布验证已通过，且回执关闭/持久化成功 |
| `published-evidence-incomplete` | 发布验证已经通过，但日志、关闭、控制台进度或摘要有故障；保留实际 source/version/deployment 事实，**不能解释成未上线或已回退** |
| `publication-not-verified` | 本次没有得到发布验证成功；须分别看 primary、原生归属和回退结果，不能据此假定网站当前版本 |
| `summary_persisted` | 摘要文件是否成功写完、同步、关闭和改名；`false` 时不要把 `.pending` 当终态 |

只有最终 summary 成功持久化才能报告摘要完整；JSONL 中 `publication-outcome.evidence_errors:[]` 写于 finalize 前，不能作为这项证明。0 字节 `.pending` 只说明独占临时文件已创建、未完成内容写入，既可能发生于随后的私有路径/权限验证，也可能是首次写入失败，不能据此确定现场根因。离线注入覆盖两条失败路径，都必须保留实际 publication/rollback 事实、标记 evidence incomplete 与 `autoRetryAllowed:false`。未知原因不通过修改 ACL、放宽验证/配额或清理旧 `.pending` 来掩盖；已有现场文件不覆盖或删除。
| `autoRetryAllowed:false` | 所有终态都禁止包装器或调用者据退出失败自动重放提升 |

`published-evidence-incomplete` 的 CLI 仍以非零退出。import 调用会抛出固定 `LOCAL_PUBLISHED_EVIDENCE_INCOMPLETE`，其 `.report` 明示上述契约；原始领域失败则保留同一异常对象，可用 `promotionResultFor(error)` 取本次安全终态。冻结的异常对象也不要求修改。调用者不得按“非零=未发布”补发，也不得把日志错误包装成回退成功。

激活前关键日志写入、同步、预算或权限核对失败，必须在任何本次切流 POST 前停止；等待中的诊断队列也要在激活栅栏重新检查。`activation-attempt` 成功持久化之后，日志故障只收集为有界证据副因，不向 publisher 抛回以触发额外 Cloudflare 操作。若同时发生真正浏览器/候选/归属/验证失败，仍由原领域异常走原有归属保护下的恢复路径，日志故障不吞掉它、不扩大恢复权限。

原始 primary 首次确定后不被 retry、cleanup、回退错误或日志 I/O 覆盖。浏览器记录首次/末次观察失败、固定阶段、代次/失败计数、实际观察到的 deadline 是否耗尽、挑战状态以及确认前后状态；TTY 单独记录 `prompted/confirmed/rejected/input_timeout/input_failed`，只有实际 abort 信号才标 input_timeout。原生恢复、各个旧 release 的浏览器检查与后续归属核对分别保留，不能用其中一项成功代表其余成功。

默认不记录原始 message/stack、完整 error.report、URL/query、HTML、请求/响应体、header、输入内容、环境变量、绑定值、Cookie 或凭据。错误类型/代码/阶段/网络代码仅接受固定白名单；可选栈帧仅保留三个发布模块内的相对文件名及限量行列。访问器不被当作可序列化数据调用，Node 懒加载 stack 无安全数据字段时可省略。未知代码记 `UNCLASSIFIED`。诊断观察者为同步入队接口，拒绝被收口；不引入后台未处理异常来代替终态。

单条日志最多 16 KiB，JSONL 最多 256 KiB，预留 64 KiB 给终态；最多接收 512 条普通进度记录、8 个不同证据错误码，摘要最多 32 KiB。超预算只标故障，不能无限排队或延长原浏览器验证预算。日志写入处理短写并同步；每个摘要用唯一新文件写完后改名。强杀/断电仍可能只留下部分日志或 `.pending`，本包不承诺跨整机故障的完整事务。

Windows 在创建子目录前先拒绝现有祖先的链接/junction，并用只读 `Get-Acl` 检查受信父目录与新文件的实际 DACL/owner：当前用户必须拥有适用于该对象的 FullControl，只允许该用户、SYSTEM、Administrators 的 Allow ACE，不允许其他读者或不可验证项。`mode:0600/0700` 不作为 Windows ACL 保证。不提权、不改 ACL、不覆盖安全策略；实际父目录权限不合格或只读探针失败就拒绝提升，须另行解决私有存储能力缺口。POSIX 检查当前 uid 与目录 0700/文件 0600。目录权限和 no-follow/exclusive 创建不提供同一操作系统用户的恶意进程隔离。

ACL 探针执行器也属于信任边界：本机策略在源码中固定 `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`，启动前检查文件及祖先为非链接、类型正确且 canonical 路径与策略一致，并把工作目录固定为该系统根。不会从 CWD、父 PATH、`SystemRoot/WINDIR` 环境、候选或命令参数搜索其它执行器；子环境仅使用该固定根。缺少此系统路径或不能确认它时激活前拒绝，不回退到裸程序名、提权或绕策略。不同 Windows 安装根须先修改并审查受信源码策略；测试中的带空格系统根及文件接口仅为显式 JS 夹具，不是 CLI 配置入口。该策略依赖系统目录的既有操作系统保护，不声称抵御已被管理员替换的系统二进制，也未在本轮执行真实能力探针。

回执中的 SHA、UUID、path、digest 先检查 `typeof === 'string'`，ID 仅接受规定的基本字符串或安全整数；验证后复制同一基本值。boxed String、`Symbol.toPrimitive`、`toString/toJSON` 钩子对象不参与转换或序列化。嵌套数组只按有界的自有数据槽复制到新数组，不调用输入的 iterator、slice/filter 或序列化方法，输出不保留输入对象引用。

回退的 `browser_status` 取已实际完成的逐 release 检查结果；后续原生 GET 失败或外部部署接管不会把全绿浏览器检查改为失败。`native_status:restored` 只表示此前恢复已被读回，末次归属复核另以 `native_recheck_status`、stage/cause 和整体 status 表达，不能据历史恢复成功推断当前归属。TTY helper 把实际观察状态通过本机同步函数桥接给浏览器诊断；该桥只用于失败分类，不提供确认、放行或重试能力，不根据异常名或总体耗时猜输入超时。桥读取失败保留真正的输入异常并标记诊断不完整。

本包只做合成 native/浏览器/TTY、内存文件系统和故障注入回归；没有用真实 Windows 用户目录证明 ACL 已满足，也没有重新运行 Edge、原生切流或回退。所有测试注入仅是受信源码调用的 JS 参数，CLI、环境变量或候选不能开启跳过 TTY、浏览器或人工确认的路径。旧失败窗口的更细原因仍未知，不能用新诊断源码推断旧错误是超时、挑战或未确认；下次正常发布还需要新的精确候选和批准窗口。

## 失败和回退

浏览器不支持、基线已变、main 已前进、制品损坏或旧站无法检查，均在切流前失败。切流后检查失败、拒绝确认、超时或配置变化，只有当前 deployment ID、独有 candidate version 和 marker 仍属于本次时，才恢复原百分比列表。其他发布者接管时拒绝覆盖。

原生恢复与恢复后的浏览器可达性分别记录。恢复后的浏览器检查不再要求人工重新批准旧版，也不退回受 BFM 阻断的 Node 公网探测。恢复成功仍保留本次发布为失败。

本机串行锁与写前归属检查不是 Cloudflare 原子 CAS；其他机器或控制台写入仍有检查到写入之间的竞态。SIGKILL、断电、整机休眠或浏览器/控制器被强杀不保证自动执行回退：保留 activation-attempt/native-active 日志、停止新提升，由唯一发布者核实原生归属后恢复。不得盲目重放或强制覆盖。

## 官方语义依据

- [Cloudflare versions 与 deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)
- [版本上传、strict 与 inherit 来源](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/)
- [Challenge 响应检测](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)
- [GitHub artifacts 元数据、摘要和下载](https://docs.github.com/en/rest/actions/artifacts)

## FastAPI/Jinja 生产接入

本次 gateway 通过显式 `ORIGIN_APP_PROFILE=server-rendered` 将 `/`、`/login`、`/admin/*`、`/big-screen` 和 `/static/*` 交给受 Cloudflare Access 保护的 origin；API 和 WebSocket 仍经过原同源/限量/凭据过滤门。只允许 `port_session` 与新应用的 `smuggling_session` 会话 Cookie，页面重定向须保持公开同源，HTML 必须保留 origin 的 nonce CSP，不允许脚本 unsafe-inline/unsafe-eval。HTTP 和 WS 服务仅监听 HOME loopback；公网使用同源 HTTPS/WSS 443。

发布者和独立审核者均须显式设置 `CLASS_RELEASE_BROWSER_PROFILE=server-rendered`。该模式检查带精确 release/profile 标记的 Jinja 登录表单、真实同源 CSS/JS 内容、匿名管理页保护和有界公共 status；保留全部 challenge、pageerror、末次原生身份、一次性独立签名及 owned restore 门。preflight/rollback 根据旧目标返回的 profile marker 使用原 Vue 检查，默认不设置变量仍为原 Vue 模式。profile 变量不传给 Edge，也不代表审批成功。

新应用使用独立数据/venv/unit/私有初始化凭据。缺失周sir专训 YOLO11n/YOLO11l 时必须显示不可用；现有通用权重不能作为专训模型替代。source/CI/prepare 通过仍须真实服务、认证、静态与同源 WS 验证。
