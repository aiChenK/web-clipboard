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

> **Before upgrading from 1.x to 2.0, stop the server and back up all data and attachments.** The automatic backup during migration to SQLite excludes attachments. Rolling back to 1.x requires the full pre-upgrade backup and discards changes made since then. See the [upgrade, backup and rollback guide](./docs/upgrade/README_EN.md).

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
- **Multiple users** — Replace the password option with `-e ACCESS_PASSWORDS='alice:password1,bob:password2'` and change the example passwords. Accounts are imported only if the account table has never been initialized. If you have single-user data, read the [migration instructions](#migrate-from-single-user-to-multi-user-mode) first.
- **Admin console** — Add `-e ADMIN_PASSWORD='admin-change-me'` and change the admin password to enable `/admin`.

The container stores data in the volume mounted at `/app/data`. The server starts listening after initial migration and startup cleanup finish. Wait for `GET /api/health` to return 200 before routing traffic to the server. Configure the container to restart automatically if the database worker stops unexpectedly and the server exits with a nonzero status.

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

Install Node.js 22.16+ (22.x) or 24+, npm, and PM2. **Only one process may write to a given data directory.**

Clone the project and create a `.env` file in the project root with permissions set to `600`. Set the port and passwords using the [environment variables](#environment-variables). Quote passwords containing `#`.

```bash
npm ci --omit=dev
pm2 startOrRestart ecosystem.config.cjs --update-env
```

After updating the code or editing `.env`, rerun the second command. If dependencies changed, rerun both commands.

### Run locally

With Node.js 22.16+ (22.x) or 24+, run `npm ci` and `npm start` from the project root, then open <http://localhost:3000>. The default setup requires no password.

### Connect the Android app

On Android 9 or later, [download and install the signed APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk). Enter a server URL your phone can reach. The app defaults to HTTPS and does not follow HTTP redirects, so use the final URL.

See the [Android guide](./android/README.md) (in Chinese) for setup and usage instructions.

## Environment variables

| Variable | Description | Default |
|---|---|---|
| `PORT` | Service port | `3000` |
| `IMPORT_PRE_1_8_USERS` | Set to `1` only when upgrading from a pre-1.8 multi-user installation without an account file. Keep the original `ACCESS_PASSWORDS` | Empty |
| `STORAGE_ROOT` | Data directory | `./data` |
| `UPLOAD_ROOT` | Single-user attachment directory | `<STORAGE_ROOT>/uploads` |
| `USERS_FILE` | Legacy account file used only for the initial import | `<STORAGE_ROOT>/users.json` |
| `SOCKET_ALLOWED_ORIGINS` | Browser socket connections default to the same origin. Separate additional origins, such as `https://app.example.com:8443`, with commas | Empty |
| `ACCESS_PASSWORD` | Single-user password. Leave empty for password-free access | Empty |
| `ACCESS_PASSWORDS` | Initial accounts in `userId:password,...` format. Imported once, only if the account table has never been initialized | Empty |
| `ADMIN_PASSWORD` | Separate admin password. If unset, `/admin` returns 404 | Empty |
| `MIGRATE_DEFAULT_USER` | Account that receives existing single-user data at startup | Empty |
| `EXPIRE_HOURS` | Message retention period in hours | `168` |
| `SHARE_MAX_EXPIRE_HOURS` | Maximum share and collection link lifetime in hours | `168` |
| `TEXT_MESSAGE_MAX_LENGTH` | Maximum characters per text message | `100000` |
| `MESSAGE_PAGE_SIZE` | Messages per page | `30` |
| `SOCKET_SYNC_LIMIT` | Messages in the initial sync | `20` |
| `FILE_CLEANUP_INTERVAL_MINUTES` | Orphan file cleanup interval in minutes | `30` |

Saved [site-wide settings](#site-wide-settings) take precedence over the corresponding environment variables.

## Reverse proxy

The server trusts one proxy hop. HTTP and HTTPS reverse proxies require no extra application environment variables. Preserve the external `Host`, including any non-default port. Overwrite `X-Forwarded-Proto` with the public request scheme and `X-Forwarded-For` with the client IP. Forward WebSocket upgrade requests.

For Nginx, use `proxy_set_header Host $http_host;` in `location /`. For example, if users visit `https://clip.example.com:3300` and the proxy drops `:3300`, browser sign-in and real-time connections fail the same-origin check.

When deploying behind a proxy, restrict access to the backend port to the proxy so clients cannot connect directly and spoof their IP address. Sign-in, API calls, attachment access and socket handshakes share a limit of five failed account password checks per source IP per minute.

## Users and administration

### Run modes

- **Single user** — With no accounts, everyone shares one clipboard. Set `ACCESS_PASSWORD` to require sign-in or leave it empty for password-free access.
- **Multiple users** — As long as at least one account exists, even if disabled, sign-in requires a username and password. Each account has its own messages and attachments.

Usernames must be 1–32 characters long and may contain only English letters, digits, underscores, and hyphens. The server converts letters to lowercase. The sign-in username cannot change after account creation.

In multi-user mode, open **Settings → Change display name** on the web home page to edit your display name. Display names can be shared by multiple accounts and may contain up to 32 Unicode code points after trimming leading and trailing whitespace. Leave the field blank to show your username. Connected web clients for your account update immediately without signing you out. The Android app continues to show your username.

`ACCESS_PASSWORDS` is for the initial account import only. Restarting the server will not import accounts again, even if the legacy account file was empty or you deleted the last account.

### Admin console

Set `ADMIN_PASSWORD` and open `/admin` to manage accounts, reset passwords, check attachment usage and service status, and edit site-wide settings.

- Administrators can change the display name of any account in the user list, including disabled accounts. Refresh the list to see changes made by users.
- Resetting a password, disabling an account, or deleting it immediately signs that user out of all browsers and disconnects their real-time connections. Disabling an account also closes its collection links.
- When deleting an account, you can also delete its data. If you keep the data, a new account with the same username will inherit it.
- Deleting the last account restores single-user mode. If `ACCESS_PASSWORD` is unset, anyone who can reach the main page can view and manage its contents.

**Switching between single-user and multi-user modes ends all web sessions and clears all share links, collection links, collection history, and usage totals.**

### Site-wide settings

Changes saved in `/admin` take effect without a restart. The server uses the saved value first, then the corresponding [environment variable](#environment-variables), then the built-in default. Enter whole numbers for all numeric settings.

| Setting | Built-in default | Allowed values |
|---|---|---|
| Message retention | 168 hours (7 days) | At least 1 hour |
| Default share lifetime | 168 hours, capped at the maximum | 1 hour up to the maximum |
| Maximum share and collection lifetime | 168 hours | At least the default share lifetime |
| Text message length limit | 100,000 characters | At least 1 character |
| Single-file upload limit | 100 MiB | At least 1 MiB |
| Disable new shares | Off | On or off |
| Require a share password | Off | On or off |
| Allow file collection | On | On or off |
| Require a collection password | Off | On or off |
| Items per collection link | 50 items | At least 1 item |
| Total size per collection link | 500 MiB | At least 1 MiB |
| Message page size | 30 messages | 1–100 messages |
| Initial WebSocket sync | 20 messages | 1–100 messages |
| Orphan file cleanup interval | 30 minutes | 1–35,791 minutes |

- **Expiration** — The server checks every 5 minutes. Shortening retention requires confirmation. The next cleanup deletes overdue messages unless they're favorites or belong to a protected group. It also removes their attachments and revokes their share links.
- **Sharing and collection** — Changes to lifetimes and password requirements apply only to new or recreated links. Disabling new shares leaves existing shares accessible. **Turning off file collection immediately closes all active collection links. Turning it back on does not restore them.**
- **Text and uploads** — The web input field accepts up to 100,000 characters. The single-file limit applies to both the main page and collection links. Collection links also enforce their remaining quota. Allow enough space at the reverse proxy for the original file, thumbnail, and form fields.
- **When changes apply** — Page size changes apply the next time messages load. The initial sync count changes on the next real-time connection. Orphan file cleanup uses the new interval as soon as you save it.

### Migrate from single-user to multi-user mode

**Back up your data and choose an empty account.** If the target account already has activity, messages, groups, collection records, or attachments, the server skips the transfer and keeps the original data.

- **Admin console** — When creating the first account in `/admin`, select the option to migrate existing single-user data.
- **Environment variables** — Keep the original data directory and set `MIGRATE_DEFAULT_USER` to the target username at startup. For example, to import `alice` for the first time, set `ACCESS_PASSWORDS=alice:password1` and `MIGRATE_DEFAULT_USER=alice`. Replace the example password.

After the transfer, the target account owns the messages, groups, and related attachments. Unset `MIGRATE_DEFAULT_USER` once the transfer succeeds. Without a transfer, single-user history remains separate.

## Usage

### Messages and groups

- **Web sign-in** — By default, you stay signed in until you go 180 days without using the app. On a shared device, choose a fixed duration of 10 minutes to 30 days. Fixed sessions expire on schedule even if you're active. Unexpired sessions survive server restarts and container replacements if you keep the browser cookie and reuse the same database.
- **History and favorites** — Favorites load on demand. Use the control at the top of either list to load older items. If switching groups fails, select Retry. You can edit your next draft while sending a message.
- **Shortcuts** — Press `Ctrl/Cmd + V` to paste text or screenshots and Enter to send text. Select at least two images and no other message types to stitch them locally in the browser. Copy or download the PNG without changing the originals.
- **Filters** — In All Messages, hide favorites, grouped messages, or both. Filtering by source disables Clear Unfavorited.
- **Groups** — Each account can have up to 5 groups, and each message can belong to at most one. Messages sent within a group go into that group. Those sent from All Messages stay ungrouped. Deleting a group moves its messages to Ungrouped and closes its collection links.
- **Automatic expiration** — Favorites and messages in groups marked Never expire are protected independently. Once both protections are gone, the original send time determines expiration. The next cleanup removes overdue messages.
- **Clear unfavorited** — On All Messages and Favorites, this covers all groups and ungrouped messages by default. With Hide grouped enabled, both views clear only ungrouped, unfavorited messages. Within a group, only that group's unfavorited messages are cleared. Keywords, type filters, and group expiration protection do not change the scope.
- **Deletion is permanent** — You can delete favorites and protected messages individually or in bulk. The trash icon deletes immediately on desktop and asks for confirmation on touchscreens and narrow screens. Deleting a message or letting it expire removes its attachments and invalidates its share links.

### Sharing and file collection

Select **Share** (分享) on a message to set the link lifetime and password. Copy or revoke links in **My Shares** (我的分享). Sharing a collected message keeps its submission source private.

Share passwords support Unicode, including emoji. After verification, the page uses a 30-minute token scoped to that share. Expiration or revocation stops further access. Downloads require verification again after a server restart or token expiry.

#### Collect files

1. Select **Collect Files** (收文件), then choose a destination group, lifetime, and limits. Links default to 24 hours, capped at the site maximum. Each account can have 10 active links. Single-user mode shares those 10 slots.
2. Send guests the link and provide any password separately. Guests can send text, images, and files without an account. The upload page shows only results from the current visit. Each item is saved separately. Duplicates count toward the quota, and deleting messages does not restore it.
3. In **My Shares → Collected Files** (我收取的), check usage, close links, or recreate them. **View Content** (查看内容) shows the remaining messages for that link, including hidden favorites and grouped messages. You can select multiple messages to delete.
4. Records remain for 7 days after a link ends. Removing a record clears its usage totals and keeps the received messages.

When creating or recreating a link, you can set quotas below the site-wide limits. Each text message, image, or file counts as one item. The total size includes UTF-8 text bytes and original file sizes.

### Important notes

- Anyone with an unprotected share link can open it. Use a unique password and a short lifetime, and revoke links you no longer need.
- Shares do not record visitor identities. Recipients can copy, download, or forward content. Avoid sharing sensitive information.
- **A collection password protects only the submission page.** Anyone who can open a password-free main page can view and manage the content received.

## Changelog

[Latest release](https://github.com/aiChenK/web-clipboard/releases/latest) · [All releases](https://github.com/aiChenK/web-clipboard/releases) · [Full changelog](CHANGELOG.md)

## Tech stack

- The server uses Node.js, Express 5, and Socket.IO.
- The web client uses HTML, CSS, and vanilla JavaScript (ES modules).
- The Android app uses Kotlin and Jetpack Compose.

## License

[MIT](LICENSE)
