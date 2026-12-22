# Web Clipboard

简体中文 | [English](./README_EN.md)

自托管的跨设备剪贴板，在浏览器和 Android 设备间实时同步文字、图片和文件。

[快速开始](#快速开始) · [下载 Android APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk) · [环境变量](#环境变量) · [全站设置](#全站设置) · [使用说明](#使用说明) · [更新日志](#更新日志)

## 功能特性

- 断线重连后自动补齐消息，向上滚动可加载历史记录。
- 粘贴文字和截图，上传多张图片或文件，预览图片、音频和视频。
- 搜索正文、文件名和备注，按类型或来源筛选，批量移动、收藏或删除消息。
- 用分组整理消息，通过收藏或分组设置保留重要内容。
- 创建限时分享链接，或用[收文件](#收文件)链接在离线时接收访客发送的内容。
- 支持免密访问、单用户密码和多用户独立空间，可在管理界面配置账号和全站设置。
- Web 版支持 PWA、深色模式和本地图片拼接。Android 客户端可从其他应用直接接收分享。

## 快速开始

### Docker 部署（推荐）

以下示例使用单用户密码。请先替换 `change-me`，启动后打开 <http://localhost:3000>。

```bash
docker run -d \
  --name web-clipboard \
  -p 3000:3000 \
  -v web-clipboard-data:/app/data \
  -e ACCESS_PASSWORD='change-me' \
  aichenk/web-clipboard:latest
```

- **免密访问**　单用户模式下去掉 `-e ACCESS_PASSWORD='change-me'`，任何能访问主页的人都能查看和管理内容。
- **多用户**　将密码参数换成 `-e ACCESS_PASSWORDS='alice:password1,bob:password2'`，替换示例密码。仅当 `users.json` 不存在时导入。已有单用户数据请先看[迁移说明](#从单用户迁移到多用户)。
- **管理界面**　添加 `-e ADMIN_PASSWORD='admin-change-me'` 并替换管理密码，即可访问 `/admin`。

容器将数据保存在挂载的 `/app/data`，通过 `PORT` 端口的 `GET /api/health` 检查服务状态，无需登录。

### Docker Compose

将以下内容保存为 `compose.yaml`，替换密码后运行 `docker compose up -d`。

```yaml
services:
  web-clipboard:
    image: aichenk/web-clipboard:latest
    ports:
      - "3000:3000"
    environment:
      ACCESS_PASSWORD: "change-me"
    restart: unless-stopped
    volumes:
      - web-clipboard-data:/app/data

volumes:
  web-clipboard-data:
```

### PM2 部署与更新

服务器需安装 Node.js 22、npm 和 PM2。克隆项目后，在项目根目录运行 `npm ci --omit=dev`，无需构建前端。

创建权限为 `600` 的 `.env` 文件，按[环境变量](#环境变量)配置端口和密码。含 `#` 的密码请用引号包围。**同一数据目录只能由一个进程写入。**

<details>
<summary>从 Docker 切换到 PM2 时，启动前先迁移数据</summary>

沿用原密码和宿主机端口，例如原映射为 `8080:3000` 时设 `PORT=8080`。先运行 `docker stop web-clipboard`，确认旧容器不会自动重启，再备份数据。

- **宿主机目录**　将 `STORAGE_ROOT` 设为原目录的绝对路径。
- **命名卷**　在项目根目录执行以下命令，将数据复制到新目录并保留原卷。按实际情况调整容器名和路径。

```bash
mkdir data && docker cp web-clipboard:/app/data/. ./data/
```

确认 PM2 用户可读写数据目录。已有 `users.json` 时无需重新导入账号。

</details>

首次启动、更新代码或修改 `.env` 后，运行以下命令。依赖变更时先运行 `npm ci --omit=dev`。

```bash
pm2 startOrRestart ecosystem.config.cjs --update-env
```

用 `pm2 logs web-clipboard` 查看日志，检查 `/api/health`、登录和历史消息。确认正常后运行 `pm2 save`，需要开机自启时按 `pm2 startup` 的提示配置。

### 本地运行

使用 Node.js 22，在项目根目录运行 `npm ci` 和 `npm start`，然后打开 <http://localhost:3000>。默认无需密码。

### 连接 Android 客户端

Android 9 及以上版本可直接连接 Web 版服务器。先[下载并安装签名 APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk)。

1. 输入手机可访问的服务器地址，点「检测服务器」。默认使用 HTTPS，应用不跟随 HTTP 重定向，请填写跳转后的最终地址。
2. 按提示登录并获取分组，选择系统分享的默认分组，保存设置。切换主页分组不会改变此设置，默认分组被删除后需重新选择。

操作说明、调试版下载和本地构建见 [Android 客户端文档](./android/README.md)。

## 环境变量

| 变量 | 说明 | 默认值 |
|---|---|---|
| `PORT` | 服务端口 | `3000` |
| `STORAGE_ROOT` | 数据根目录 | `./data` |
| `SOCKET_ALLOWED_ORIGINS` | 网页实时连接默认仅限同源。额外来源用逗号分隔，如 `https://app.example.com:8443` | 空 |
| `ACCESS_PASSWORD` | 单用户访问密码，留空则免密 | 空 |
| `ACCESS_PASSWORDS` | 初始用户列表，格式为 `userId:password,...`，仅在 `users.json` 不存在时导入一次 | 空 |
| `ADMIN_PASSWORD` | 独立管理密码。未设置时 `/admin` 和 `/api/admin/*` 返回 404 | 空 |
| `MIGRATE_DEFAULT_USER` | 启动时接收单用户历史数据的目标用户名 | 空 |
| `EXPIRE_HOURS` | 消息保留期（小时） | `168` |
| `SHARE_MAX_EXPIRE_HOURS` | 分享和收文件链接的最长有效期（小时） | `168` |
| `TEXT_MESSAGE_MAX_LENGTH` | 单条文本消息字符数上限 | `100000` |
| `MESSAGE_PAGE_SIZE` | 每页消息条数 | `30` |
| `SOCKET_SYNC_LIMIT` | 实时连接首次同步条数 | `20` |
| `FILE_CLEANUP_INTERVAL_MINUTES` | 孤儿文件清理间隔（分钟） | `30` |

后台保存的[全站设置](#全站设置)优先于对应环境变量。

## 用户与管理

### 运行模式

以下路径均相对于 `STORAGE_ROOT`。服务根据 `users.json` 中的用户数量切换模式。

- **单用户**　用户表为空时，由 `ACCESS_PASSWORD` 决定是否需要密码。消息和附件保存在 `messages.json` 和 `uploads/`。
- **多用户**　至少有一个账号时，使用用户名和密码登录。每个账号独立使用 `users/<userId>/` 下的 `messages.json` 和 `uploads/`。已有用户表时，修改 `ACCESS_PASSWORDS` 不会更新账号。

用户名统一转为小写，须匹配 `^[a-z0-9_-]{1,32}$`，创建后不可更名。多用户密码使用独立盐值和 scrypt 哈希，用户表权限为 `0600`。

### 管理界面

设置 `ADMIN_PASSWORD` 后访问 `/admin`，可增删或启停账号、重置密码、查看存储占用和运行状态、修改全站设置。管理接口使用独立的 `x-admin-password` 请求头。

重置密码、禁用或删除账号会立即断开该用户的连接。禁用账号还会关闭其收文件链接。删除账号时可选择同时清除数据。删除最后一个账号会回到单用户模式，若未设置 `ACCESS_PASSWORD`，主页将允许免密访问。

**切换单用户和多用户模式会清除全部分享链接、收文件链接、收文件历史和累计用量。**

### 全站设置

在 `/admin` 保存设置无需重启。启动时各项按 **`<STORAGE_ROOT>/settings.json` → 对应环境变量 → 内置默认值** 的顺序取值。后台每次保存都会写入整个表单，之后仅修改环境变量不会覆盖已保存的值。

| 设置 | 内置默认值 | 取值范围 | 保存后的生效时机 | 环境变量 |
|---|---|---|---|---|
| 消息保留期 | 168 小时（7 天） | 正整数（小时） | 下一轮过期清理，运行期间每 5 分钟检查一次 | `EXPIRE_HOURS` |
| 分享默认有效期 | 168 小时，受最长有效期限制 | 1 小时至最长有效期 | 下次创建分享时作为默认值 | — |
| 分享与收文件最长有效期 | 168 小时 | 正整数（小时），不低于分享默认有效期 | 限制新建的分享和收文件链接 | `SHARE_MAX_EXPIRE_HOURS` |
| 单条文本长度上限 | 100,000 字符 | 正整数（字符） | 下次提交文本时由服务端校验 | `TEXT_MESSAGE_MAX_LENGTH` |
| 单个文件上传上限 | 100 MiB | 至少 1 MiB | 下次上传起生效，主页与收文件共用，主页提示实时更新 | — |
| 禁止新建分享 | 关闭 | 开关 | 立即隐藏入口并拒绝创建请求 | — |
| 分享必须设置密码 | 关闭 | 开关 | 立即要求新分享提供密码 | — |
| 允许收文件 | 开启 | 开关 | 关闭时立即停止创建和投递，关闭所有进行中的链接。重新开启不会恢复旧链接 | — |
| 收文件必须设置密码 | 关闭 | 开关 | 下次新建或重新创建收文件链接时生效 | — |
| 单链接收取数量上限 | 50 项 | 正整数 | 新建或重新创建时可调低，每条文字、每张图片或每个文件计一项 | — |
| 单链接收取容量上限 | 500 MiB | 至少 1 MiB | 新建或重新创建时可调低，累计文字的 UTF-8 字节数和原件大小 | — |
| 消息分页大小 | 30 条 | 1–100 条 | 下次加载首屏、搜索结果或历史消息时生效 | `MESSAGE_PAGE_SIZE` |
| WebSocket 首次同步条数 | 20 条 | 1–100 条 | 单用户下次连接时，或多用户下次加入用户房间时生效 | `SOCKET_SYNC_LIMIT` |
| 孤儿文件清理间隔 | 30 分钟 | 1–35,791 分钟 | 修改后从保存时刻按新间隔重新计时 | `FILE_CLEANUP_INTERVAL_MINUTES` |

- 数值须为整数，上限为 `9007199254740991`，容量换算为字节后也须在此范围内。Web 输入框仍限 `100000` 字符。
- 上传 1 GiB 文件可将单文件上限设为 `1024`。收文件还受链接剩余容量限制。反向代理需容纳整个请求，包括原件、缩略图和表单字段。
- 缩短保留期需确认。下次清理会删除已超期、未收藏且未受分组保护的消息及其附件和分享。
- 两个分享开关同时开启时，优先禁止新建分享。已有分享沿用原有效期和密码。

### 从单用户迁移到多用户

**先备份数据，确认目标账号目录下没有 `messages.json`。** 如果目标文件已存在且非空，服务会跳过迁移并删除原单用户的 `messages.json`。

- **管理界面**　在 `/admin` 创建第一个账号时勾选迁移现有单用户数据。
- **环境变量**　沿用原数据目录，启动时指定目标账号。例如首次导入 `alice` 时，将 Docker 示例中的单用户密码参数换成 `-e ACCESS_PASSWORDS='alice:password1' -e MIGRATE_DEFAULT_USER=alice`，并替换示例密码。

迁移会将原 `messages.json` 和 `uploads/` 移至目标用户目录。未迁移时，原数据保留在磁盘上，多用户模式不会读取。

## 使用说明

### 消息与分组

- **网页登录**　有效期可选 10 分钟至 30 天，默认 30 天。刷新页面不续期，服务重启或更换容器后需重新登录。
- **快捷操作**　按 `Ctrl/Cmd + V` 粘贴文字或截图，按 Enter 发送文字。只选中图片且至少选两张时，可在浏览器本地拼接并复制或下载 PNG，原图保持不变。
- **筛选**　在「全部消息」中可隐藏已收藏、已分组的消息。浏览器按账号记住这两项选择。按来源筛选时，「清空未收藏」不可用。
- **分组**　每个账号最多建 5 个分组，每条消息最多属于一个组。在组内发送会自动归组，在「全部消息」中发送则归入未分组。删除分组会将消息移至未分组，并关闭该组的收文件链接。
- **自动过期**　收藏消息或为所在分组开启「不自动过期」，任一项即可防止消息过期。两种保护都失效后，按原发送时间计算，已超期的消息会在下一轮清理时删除。
- **清空未收藏**　「全部消息」和「收藏」默认覆盖所有分组及未分组。开启「隐藏已分组」后，两页只清空未分组的未收藏消息。具体分组只清空本组未收藏消息。关键词、类型筛选和分组过期保护不影响清空范围。
- **删除不可撤销**　单条或批量删除都能移除已收藏或受分组保护的消息。桌面端点击垃圾桶直接删除，触屏或窄屏下需确认。消息删除或过期后，附件一并删除，关联分享失效。

### 分享与收文件

点击消息的「分享」设置有效期和访问密码，在「我的分享」中复制或撤回链接。分享收到的消息时，访客看不到投递来源。

#### 收文件

1. 点击「收文件」，选择接收分组、有效期和限额。链接默认有效 24 小时，受全站最长有效期限制。每个账号最多同时使用 10 个链接，单用户模式共用 10 个名额。
2. 将链接发给访客，密码另行告知。访客无需账号即可发送文字、图片或文件，上传页只显示本次投递结果。每项单独保存，重复投递分别占用额度，删除消息不返还额度。
3. 在「我的分享」→「我收取的」查看用量、关闭或重新创建链接。「查看内容」会显示该链接下仍保留的消息，包括隐藏的收藏和已分组消息，可多选删除。
4. 链接结束后，记录保留 7 天。删除记录会清除累计用量，已收到的消息仍会保留。

### 注意事项

- 未设密码的分享链接可由任何持有者打开。建议设置独立密码和较短有效期，及时撤回不再使用的链接。
- 分享不记录访客身份，内容可能被复制、下载或转发。请勿分享敏感信息。
- **收文件密码只保护投递页。** 若主页免密，任何能打开主页的人都能查看和管理收到的内容。

### 第三方客户端

- `GET /api/auth/status` 返回 `mode` 和 `requirePassword`。有效的多用户会话还返回当前账号的 `userId` 和 `displayName`，不会返回用户列表。
- `POST /api/messages` 仅接收 `type: "text"` 的文本消息，JSON 请求体上限为 10 MiB。
- `POST /api/messages/upload` 使用 `multipart/form-data`，`file` 传原件，`type` 填 `image` 或 `file`，图片可附带 `thumbnail`。密码保护站点请带上 `x-access-password` 请求头，多用户模式还需 `x-user-id`。

## 更新日志

[最新版本](https://github.com/aiChenK/web-clipboard/releases/latest) · [全部发布](https://github.com/aiChenK/web-clipboard/releases) · [完整更新日志](CHANGELOG.md)

## 技术栈

- 服务端使用 Node.js、Express 5 和 Socket.IO。
- Web 使用 HTML、CSS 和原生 JavaScript（ES Modules）。
- Android 使用 Kotlin 和 Jetpack Compose。

## License

[MIT](LICENSE)
