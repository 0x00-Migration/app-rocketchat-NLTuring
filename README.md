# Rocket.Chat · 团队聊天（Dopame OS 迁移版）

把开源项目 [Rocket.Chat](https://github.com/RocketChat/Rocket.Chat)（★ 46,556，MIT）迁到 Dopame OS 的版本，
按项目卡的核心功能清单实现：首次建管理员 → 建频道、实时聊天 → 私信、讨论串、表情回应 → 上传文件并下载。

## 原项目

- 地址：<https://github.com/RocketChat/Rocket.Chat>
- 许可证：MIT（Copyright (c) 2015-2022 Rocket.Chat Technologies Corp.）。`ee/` 目录是专有许可，本仓库**没有使用其中任何代码**。
- 本迁移版**没有拷贝上游源码**：上游是 Meteor（Node）应用，前端是 React。这里按项目卡的核心功能清单重新实现了后端和界面。

## 改了什么

| | 原项目 Rocket.Chat | 本迁移版 |
|---|---|---|
| 后端 | Meteor 打包出的 bundle（Node） | 单个进程：`node:http` + 自己实现的 WebSocket 握手与帧（`src/server/ws.ts`），不依赖任何 Bun 专有接口 |
| 实时 | Meteor DDP（WebSocket）+ MongoDB 变更流 | WebSocket，按房间成员扇出；连不上退回 SSE |
| 存储 | MongoDB（必需） | MongoDB 优先（现场安装、地址可配）；连不上或驱动加载不了时退到本地 JSON 文件 |
| 口令哈希 | bcrypt | bcryptjs（纯 JS，acdev 不接受原生模块） |
| 界面 | React | 纯 DOM，无框架，全部用原生语义元素 |

没有走项目卡建议的「Meteor bundle 整目录作后端」：bundle 里的原生模块只在 Linux 上有，
开发机是 Windows，无法构建也无法实测；本机的 `acdev dev` 实际用 Node 起后端，bundle 也跑不起来。
所以按核心功能清单重写，README 如实写明这一差异。

## 服务

- **随包带的**：没有。后端依赖（bcryptjs、mongodb）在构建时打进 `backend/server.js`。
- **现场安装的**：MongoDB（许可证不允许随包）。
  - 默认地址 `mongodb://127.0.0.1:27017/?directConnection=true`，库名 `rocketchat`。
  - 地址在「Administration → Settings」里改，可以先「Test connection」。环境变量 `ROCKETCHAT_MONGO_URL` / `ROCKETCHAT_MONGO_DB` 只在直接运行后端时生效
    （例如 `bun .acde/backend/server.js`）；acdev 运行时自己构造后端的环境，不会把这两个变量传进去。
  - 本实现不用变更流，**不需要副本集**，单节点即可。
  - 连不上时应用不会崩：退到 `$ACDE_APP_DATA/data/` 下的本地 JSON 文件，页面顶部显示原因；
    本地还没有数据时会每 20 秒重试，MongoDB 起来后自动切过去。
- **文件**：上传的内容存 `$ACDE_APP_DATA/files/`（元信息在存储层）；下载时写进用户的「下载」文件夹。

## 核心功能怎么验

界面语言跟随系统语言；下面按英文界面写。开发时用 `bun install && acdev dev`（或 `acdev test`）。

1. **首次建管理员**：打开应用 → 「Set up Rocket.Chat」填 Username、Password → 「Create administrator」→ 进入聊天界面，左下角显示「Live connection established」。
2. **建频道，两个窗口实时聊天**：「New channel」→ 填 Channel name → 「Create channel」→ 在 Message 框输入后「Send」，消息立即出现；再开一个窗口进同一频道，不刷新也能看到新消息。
3. **私信、讨论串、表情回应**：
   - 私信：管理员在「Administration → New user」建第二个用户 → 「New direct message」填对方用户名 → 发消息。
   - 讨论串：消息下「Reply in thread」→ 右侧面板里输入并「Send reply」，父消息显示「N replies」。
   - 表情回应：消息下「Add reaction」→ 选一个表情，出现「React with 👍 (1)」；再点一次取消。
4. **上传一个文件并下载**：「Attach file」选文件 → 「Send」→ 消息里出现文件 → 点「Download 文件名」→ 提示「Saved … to Downloads」，文件在「下载」文件夹里。

### 本机实测情况（如实）

`acdev test`（Windows + acdev 1.2.3；测试会话里后端由 **Bun** 运行并连上本机 **MongoDB 7.0.14**，也就是验收配置）下，
`e2e/rocketchat.e2e.ts` 的 5 个测试全部通过：首次建管理员并建立实时连接、建频道并发消息、讨论串回复与表情回应、上传文件并下载、
私信（建用户 → 发起私信 → 发消息）。

`acdev dev` 会话里（本机实际由 **Node 24** 起后端，用的是本地文件存储，原因见「已知问题」）手工走过：首次建管理员、建频道、发消息、
讨论串回复、表情回应、上传文件、下载文件（内容一致）、管理页列出用户；WebSocket 实时连接建立，控制台无报错。

另外用真实的 Bun 1.4.5 直接运行 `acdev build` 的产物（`bun .acde/backend/server.js`），连本机 MongoDB 7.0.14，
用脚本走通了：建管理员、建频道、**同一用户的两条 WebSocket 连接都收到频道消息**、讨论串回复、表情回应（两条连接都收到）、
上传文件、带附件的消息、下载文件（字节一致）、建第二个用户、私信、状态显示存储为 MongoDB 且实时连接数为 2。
这一步绕过了 acdev 运行时（运行时在本机用 Node 起后端），所以它验证的是「Bun + MongoDB」这一级的后端逻辑，不是界面。

## 新功能

没有新增原项目没有的功能。

## 总管

- **总管能操作**：按钮、输入框、列表、对话框都用原生元素并带可读的名字（见上面每一步的引号），状态变化写成文字（提示条、`role="status"` 的连接状态）。
- **总管能调用**：`acde.config.jsonc` 里声明了 14 个动作，页面一加载就注册处理函数（`src/agent-actions.js`），登录页上也能调用 `setup-admin` / `login`。
  覆盖四条核心功能：`setup-admin`、`login`、`logout`、`list-rooms`、`create-channel`、`start-direct-message`、`send-message`、`read-messages`、`reply-in-thread`、`read-thread`、`toggle-reaction`、`list-users`、`create-user`、`status`。
  本机用 `acdev action` 调过 `create-user`、`start-direct-message`、`send-message`、`read-messages`，都返回成功；其余动作没有逐个调过。

## AI 工具

本迁移由 AI 编码助手（ZCode）完成：读 acdev 文档与 SDK 类型、写后端与前端、在 acdev 运行时里实测、提交推送。

## 已知问题与未验证项

- **在 Node 上跑不了 MongoDB 这一级。** acdev 打包后的 mongodb 驱动用了 `import.meta.require`（Bun 才有），
  在 Node 上加载失败，应用退到本地文件存储，页面顶部写明原因（本机的 `acdev dev` 会话实测就是这一级）。
  Bun + MongoDB 这一级在 `acdev test` 里跑过（上面的 5 个测试），但没有在 `acdev dev` 会话里以 Bun 身份跑过，也没有在 Dopame OS 上跑过。
- **两个窗口实时聊天没有在本机实测。** 侧栏的「New window」调用 `open('rocketchat')`（配置里声明了 `multiple` 和 `open` 自己的 id）；
  但本机的单窗口 `acdev dev` 会话不支持，点了会提示 `apps.open is not supported in this session`，所以第二个窗口没开出来过。
  服务端这一半验证过：同一用户的两条 WebSocket 连接都能收到频道消息（Bun + MongoDB 脚本，见上）。
- **e2e 测试只在 Windows 上跑过。** 每个测试开头会清空本机 MongoDB 里名为 `rocketchat` 的库（只放这个应用的数据），再刷新页面从「首次设置」开始；
  本机没有 MongoDB 时这一步自动跳过，后端用每个测试各自隔离的本地文件。Linux / Dopame OS 上没有跑过。
- 管理页能打开并列出用户（实测无报错），但没有逐项操作过；设置页没有点过。只有管理员能建用户，没有自助注册。
- 私有群（`type: 'p'`）后端有接口，界面上没有入口。
- 讨论串、消息编辑删除、搜索、@提及、未读计数、文件大小上限之外的分片上传都没有做。
- 只有一个后端进程，实时事件不跨进程；MongoDB 变更流没有用，所以不需要副本集。
