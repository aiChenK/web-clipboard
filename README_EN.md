# Web Clipboard

[简体中文](./README.md) | English

A self-hosted clipboard that syncs text, images, and files across browsers and Android devices in real time.

[Quick start](#quick-start) · [Download Android APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk) · [Environment variables](#environment-variables) · [Site-wide settings](#site-wide-settings) · [Usage](#usage) · [Changelog](#changelog)

## Features

- Catch up automatically after reconnecting and scroll up to load older messages.
- Paste text and screenshots, upload multiple images or files, and preview images, audio, and video.
- Search messages, filenames, and notes. Filter by type or source and move, favorite, or delete items in bulk.
- Organize messages into groups and keep important items by marking them as favorites or protecting a group from expiration.
- Share messages with expiring links or [collect files](#collect-files) from guests, even while you're offline.
- Choose password-free access, a single password, or separate user accounts. Manage accounts and site settings in the admin console.
- Install the web app as a PWA, switch to dark mode, and stitch images locally. On Android, share directly from other apps.

## Quick start

### Docker (recommended)

This example uses a single password. Replace `change-me` before starting the container, then open <http://localhost:3000>.

```bash
docker run -d \
  --name web-clipboard \
  -p 3000:3000 \
  -v web-clipboard-data:/app/data \
  -e ACCESS_PASSWORD='change-me' \
  aichenk/web-clipboard:latest
```

- **Password-free access** — In single-user mode, omit `-e ACCESS_PASSWORD='change-me'`. Anyone who can reach the main page can view and manage its contents.
- **Multiple users** — Replace the password option with `-e ACCESS_PASSWORDS='alice:password1,bob:password2'` and change the example passwords. Accounts are imported only if `users.json` is missing. If you have single-user data, read the [migration instructions](#migrate-from-single-user-to-multi-user-mode) first.
- **Admin console** — Add `-e ADMIN_PASSWORD='admin-change-me'` and change the admin password to enable `/admin`.

The container stores data in the volume mounted at `/app/data`. Docker checks `GET /api/health` on the configured `PORT` without signing in.

### Docker Compose

Save the following as `compose.yaml`, replace the password, and run `docker compose up -d`.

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

### Deploy and update with PM2

Install Node.js 22, npm, and PM2 on the server. Clone the project and run `npm ci --omit=dev` from the project root. The web client needs no build step.

Create a `.env` file with permissions set to `600`. Configure the port and passwords using the [environment variables](#environment-variables). Quote passwords containing `#`. **Only one process may write to a given data directory.**

<details>
<summary>Migrate existing data before switching from Docker to PM2</summary>

Keep your existing passwords and host port. For example, set `PORT=8080` for a previous mapping of `8080:3000`. Run `docker stop web-clipboard`, make sure the old container will stay stopped, and back up the data.

- **Bind mount** — Set `STORAGE_ROOT` to the absolute path of the original directory on the host.
- **Named volume** — Run the following command from the project root to copy the data into a new directory and keep the original volume. Adjust the container name and paths as needed.

```bash
mkdir data && docker cp web-clipboard:/app/data/. ./data/
```

Check that the PM2 user can read and write the data directory. If `users.json` already exists, you can skip importing accounts.

</details>

Run this command to start the service and repeat it after changing the code or `.env`. If dependencies changed, run `npm ci --omit=dev` first.

```bash
pm2 startOrRestart ecosystem.config.cjs --update-env
```

Check `pm2 logs web-clipboard`, `/api/health`, sign-in, and message history. Once everything works, run `pm2 save`. To start on boot, follow the instructions from `pm2 startup`.

### Run locally

With Node.js 22, run `npm ci` and `npm start` from the project root, then open <http://localhost:3000>. The default setup requires no password.

### Connect the Android app

Android 9 and later can use the same server as the web client. [Download the signed APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk) and install it.

1. Enter a server address your phone can reach and tap **Check server** (检测服务器). The app defaults to HTTPS and does not follow HTTP redirects. Enter the final URL.
2. Sign in if prompted, load the groups, choose a default group for shares from other apps, and save. Switching groups on the home screen leaves this setting unchanged. If the default group is deleted, choose a new one.

See the [Android guide](./android/README.md) (in Chinese) for usage instructions, debug downloads, and local builds.

## Environment variables

| Variable | Description | Default |
|---|---|---|
| `PORT` | Service port | `3000` |
| `STORAGE_ROOT` | Data directory | `./data` |
| `SOCKET_ALLOWED_ORIGINS` | Browser socket connections default to the same origin. Separate additional origins, such as `https://app.example.com:8443`, with commas | Empty |
| `ACCESS_PASSWORD` | Single-user password. Leave empty for password-free access | Empty |
| `ACCESS_PASSWORDS` | Initial accounts in `userId:password,...` format. Imported once, only if `users.json` is missing | Empty |
| `ADMIN_PASSWORD` | Separate admin password. If unset, `/admin` and `/api/admin/*` return 404 | Empty |
| `MIGRATE_DEFAULT_USER` | Account that receives existing single-user data at startup | Empty |
| `EXPIRE_HOURS` | Message retention period in hours | `168` |
| `SHARE_MAX_EXPIRE_HOURS` | Maximum share and collection link lifetime in hours | `168` |
| `TEXT_MESSAGE_MAX_LENGTH` | Maximum characters per text message | `100000` |
| `MESSAGE_PAGE_SIZE` | Messages per page | `30` |
| `SOCKET_SYNC_LIMIT` | Messages in the initial sync | `20` |
| `FILE_CLEANUP_INTERVAL_MINUTES` | Orphan file cleanup interval in minutes | `30` |

Saved [site-wide settings](#site-wide-settings) take precedence over the corresponding environment variables.

## Users and administration

### Run modes

Paths below are relative to `STORAGE_ROOT`. The number of accounts in `users.json` determines the mode.

- **Single user** — With no accounts, `ACCESS_PASSWORD` determines whether sign-in is required. Messages and attachments are stored in `messages.json` and `uploads/`.
- **Multiple users** — With at least one account, sign in with a username and password. Each account has its own `messages.json` and `uploads/` under `users/<userId>/`. Changing `ACCESS_PASSWORDS` has no effect once the user file exists.

Usernames are converted to lowercase, must match `^[a-z0-9_-]{1,32}$`, and cannot be changed later. The server hashes each account password with scrypt and a unique salt. The user file has permissions `0600`.

### Admin console

Set `ADMIN_PASSWORD` and open `/admin` to add, remove, enable, or disable accounts, reset passwords, inspect storage usage and service status, and edit site-wide settings. The admin API uses a separate `x-admin-password` header.

Resetting a password, disabling an account, or deleting it immediately disconnects that user. Disabling an account also closes its collection links. When deleting an account, you can also remove its data. Deleting the last account restores single-user mode, leaving the main page open to anyone if `ACCESS_PASSWORD` is unset.

**Switching between single-user and multi-user modes clears all share links, collection links, collection history, and usage totals.**

### Site-wide settings

Changes saved in `/admin` take effect without a restart. At startup, the server checks **`<STORAGE_ROOT>/settings.json` → corresponding environment variable → built-in default** for each setting. Saving writes the entire form, so later changes to environment variables alone cannot override saved values.

| Setting | Built-in default | Allowed values | When it takes effect after saving | Environment variable |
|---|---|---|---|---|
| Message retention | 168 hours (7 days) | Positive integer in hours | At the next expiration check, every 5 minutes while running | `EXPIRE_HOURS` |
| Default share lifetime | 168 hours, capped at the maximum | 1 hour up to the maximum | Default for the next share | — |
| Maximum share and collection lifetime | 168 hours | Whole hours, at least the default share lifetime | Applies to new share and collection links | `SHARE_MAX_EXPIRE_HOURS` |
| Text message length limit | 100,000 characters | Positive integer in characters | Server checks the next text submission | `TEXT_MESSAGE_MAX_LENGTH` |
| Single-file upload limit | 100 MiB | At least 1 MiB | Next upload on the main page or via a collection link. The main page shows the new limit immediately | — |
| Disable new shares | Off | On or off | Immediately hides the share action and blocks creation requests | — |
| Require a share password | Off | On or off | Immediately requires a password for new shares | — |
| Allow file collection | On | On or off | Turning this off immediately blocks new links and submissions and closes active links. Turning it back on leaves those links closed | — |
| Require a collection password | Off | On or off | Applies to new and recreated collection links | — |
| Items per collection link | 50 items | Positive integer | Can be lowered when creating or recreating a link. Each text message, image, or file counts as one item | — |
| Total size per collection link | 500 MiB | At least 1 MiB | Can be lowered when creating or recreating a link. Counts UTF-8 text bytes and original file sizes | — |
| Message page size | 30 messages | 1–100 messages | Next load of the first page, search results, or older messages | `MESSAGE_PAGE_SIZE` |
| Initial WebSocket sync | 20 messages | 1–100 messages | Next connection in single-user mode or next join of the user's room in multi-user mode | `SOCKET_SYNC_LIMIT` |
| Orphan file cleanup interval | 30 minutes | 1–35,791 minutes | Changing the interval restarts the timer from the time of the save | `FILE_CLEANUP_INTERVAL_MINUTES` |

- Enter whole numbers up to `9007199254740991`. Sizes must also fit this limit after conversion to bytes. The web input field still allows at most `100000` characters.
- To upload a 1 GiB file, set the single-file limit to `1024`. Collection links also enforce their remaining quota. Allow enough space at the reverse proxy for the entire request, including the original, thumbnail, and form fields.
- Shortening retention requires confirmation. The next cleanup deletes expired messages, attachments, and shares only if the messages are neither favorites nor protected by a group.
- If both share switches are on, disabling new shares takes precedence. Existing shares keep their original expiration times and passwords.

### Migrate from single-user to multi-user mode

**Back up your data and check that the target account's directory has no `messages.json`.** If the target file exists and is nonempty, the server skips migration and deletes the original single-user `messages.json`.

- **Admin console** — When creating the first account in `/admin`, select the option to migrate existing single-user data.
- **Environment variables** — Keep the original data directory and specify the target account at startup. For example, when importing `alice` for the first time, replace the single-user password option in the Docker example with `-e ACCESS_PASSWORDS='alice:password1' -e MIGRATE_DEFAULT_USER=alice` and change the example password.

Migration moves the original `messages.json` and `uploads/` into the target account's directory. Without migration, the original data stays on disk and is ignored in multi-user mode.

## Usage

### Messages and groups

- **Web sign-in** — Choose a session duration from 10 minutes to 30 days (default 30 days). Refreshing the page does not extend the session. Sign in again after a server restart or container replacement.
- **Shortcuts** — Press `Ctrl/Cmd + V` to paste text or screenshots and Enter to send text. Select at least two images and no other message types to stitch them locally in the browser. Copy or download the PNG without changing the originals.
- **Filters** — In All Messages, hide favorites, grouped messages, or both. The browser remembers these choices per account. Filtering by source disables Clear Unfavorited.
- **Groups** — Each account can have up to 5 groups, and each message can belong to at most one. Messages sent within a group go into that group. Those sent from All Messages stay ungrouped. Deleting a group moves its messages to Ungrouped and closes its collection links.
- **Automatic expiration** — Favorites and messages in groups marked Never expire are protected independently. Once both protections are gone, the original send time determines expiration. The next cleanup removes overdue messages.
- **Clear unfavorited** — On All Messages and Favorites, this covers all groups and ungrouped messages by default. With Hide grouped enabled, both views clear only ungrouped, unfavorited messages. Within a group, only that group's unfavorited messages are cleared. Keywords, type filters, and group expiration protection do not change the scope.
- **Deletion is permanent** — You can delete favorites and protected messages individually or in bulk. The trash icon deletes immediately on desktop and asks for confirmation on touchscreens and narrow screens. Deleting a message or letting it expire removes its attachments and invalidates its share links.

### Sharing and file collection

Select **Share** (分享) on a message to set the link lifetime and password. Copy or revoke links in **My Shares** (我的分享). Sharing a collected message keeps its submission source private.

#### Collect files

1. Select **Collect Files** (收文件), then choose a destination group, lifetime, and limits. Links default to 24 hours, capped at the site maximum. Each account can have 10 active links. Single-user mode shares those 10 slots.
2. Send guests the link and provide any password separately. Guests can send text, images, and files without an account. The upload page shows only results from the current visit. Each item is saved separately. Duplicates count toward the quota, and deleting messages does not restore it.
3. In **My Shares → Collected Files** (我收取的), check usage, close links, or recreate them. **View Content** (查看内容) shows the remaining messages for that link, including hidden favorites and grouped messages. You can select multiple messages to delete.
4. Records remain for 7 days after a link ends. Removing a record clears its usage totals and keeps the received messages.

### Important notes

- Anyone with an unprotected share link can open it. Use a unique password and a short lifetime, and revoke links you no longer need.
- Shares do not record visitor identities. Recipients can copy, download, or forward content. Avoid sharing sensitive information.
- **A collection password protects only the submission page.** Anyone who can open a password-free main page can view and manage the content received.

### Third-party clients

- `GET /api/auth/status` returns `mode` and `requirePassword`. A valid multi-user session also returns the current account's `userId` and `displayName`. The response never includes a user list.
- `POST /api/messages` accepts only text messages with `type: "text"`. The JSON body limit is 10 MiB.
- `POST /api/messages/upload` accepts `multipart/form-data`. Send the original in `file` and set `type` to `image` or `file`. Images may include a `thumbnail`. On password-protected sites, include the `x-access-password` header. Multi-user mode also requires `x-user-id`.

## Changelog

[Latest release](https://github.com/aiChenK/web-clipboard/releases/latest) · [All releases](https://github.com/aiChenK/web-clipboard/releases) · [Full changelog](CHANGELOG.md)

## Tech stack

- The server uses Node.js, Express 5, and Socket.IO.
- The web client uses HTML, CSS, and vanilla JavaScript (ES modules).
- The Android app uses Kotlin and Jetpack Compose.

## License

[MIT](LICENSE)
