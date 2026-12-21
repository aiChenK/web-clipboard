# Web Clipboard

English | [简体中文](./README.md)

A cross-device clipboard synchronization tool supporting real-time synchronization of text, images, and files.

Use the [native Android app](./android/README.md) to send and receive text, photos, and files. Search messages, edit notes, organize items in groups or in bulk, and manage sharing and file collection links. You can also share directly to Web Clipboard from WeChat, your gallery, a file manager, or a browser.

## Features

- **Multi-Device Real-Time Sync**
  - Instant cross-device synchronization powered by WebSocket, with auto-reconnection and missed-message backfill
  - Chatbox-style message cards with smooth infinite scroll history loading
  - Reliable server-side persistence, ensuring zero data loss upon server restarts
- **Rich Media & Interactive Experience**
  - **Text**: One-click quick copy, markdown inline code/code block rendering, and auto-hyperlink detection
  - **Images**: Direct paste from clipboard screenshot or multi-image upload, adaptive thumbnails with dynamic original image fetching, and auto-transcoding for HEIC
  - **Audio, Video & Files**: Direct in-card inline playback preview for audio/video media, and easy upload/download for any file format
  - **Message Remarks**: Add and edit multi-line contextual remarks for any message, synced in real-time across devices
  - **Deep Clipboard Integration**: Press `Ctrl/Cmd + V` anywhere on the page to capture clipboard text or screenshots instantly
- **Global Search & Filter**
  - Instant fuzzy search across text content, filenames, and remarks with luminous keyword highlighting
  - Category pill filters (All / Text / Image / Video / File) with combined keyword search support
  - On All Messages, use the filter next to the search box to hide favorites, grouped messages, or both. The browser remembers each account's choices when you clear a search or reload the page.
  - With grouped messages hidden, Clear Unfavorited on All Messages and Favorites removes only ungrouped, unfavorited messages. In a specific group, it removes only that group's unfavorited messages. Keywords and type filters do not change what gets cleared.
- **Batch Actions and Image Stitching**
  - Select any mix of text, images, and files to move them to an existing group or Ungrouped, add or remove favorites, or delete them. Changes sync across devices signed in to the same account.
  - The built-in Stitch Images plugin combines original images locally in your browser. Adjust the order, direction, sizing, and spacing, then copy or download the PNG.
- **Secure Sharing**
  - Generate standalone shareable links for any message with custom passwords and expiration durations
  - Dedicated "My Shares" panel to view, copy, or revoke active share links anytime
- **[Collect Files](#collect-files)**
  - Create a temporary upload link. Guests can send files without an account, even while you are offline. The upload page shows only results from the current visit.
  - Each original file becomes a separate message. Filter messages and favorites by source or search by link name or uploader nickname. Sharing a message keeps its collection details private.
- **User Isolation & Access Control**
  - **Multiple Modes**: Support for public password-free mode, single-user password mode, and multi-user isolated mode
  - **Multi-User Isolation**: Username + password sign-in maps to an independent workspace with complete data and file isolation
  - **Admin Console**: Set `ADMIN_PASSWORD` to manage users, reset passwords, enable/disable accounts and inspect storage usage from `/admin`
  - **Session Expiration Control**: Selectable session validity durations (10 minutes to 30 days) with auto-logout upon expiry
- **Optimized Experience & Maintenance**
  - **PWA Ready**: Installable to desktop or mobile home screens for a fast, native-like app experience
  - Sent messages fade in and deleted messages fade out and collapse. Both animations respect the system’s reduced motion setting (v1.8.7+)
  - **Local Fast-Open Cache**: IndexedDB smart caching for images, providing instant loading under weak networks with automatic LRU eviction
  - **Automated Lifecycle**: Auto-cleanup of expired messages and scheduled orphan file removal, with support for single message deletion and one-click clearing of unfavorited messages (v1.8.1+)
  - **Unified Visual Language & Tab Counts**: Paper-and-ink UI across the main app and share page; the Messages / Favorites tabs show live totals (v1.8.1+)
  - **Dark Mode**: One-click toggle in the header (floating button on the share page); follows the system `prefers-color-scheme` by default, remembers the choice locally and syncs it across tabs; all dark-mode text keeps a ≥ 4.5:1 contrast ratio (v1.8.2+)

## Quick Start

### Docker Deployment (Recommended)

```bash
# Pull the image
docker pull aichenk/web-clipboard:latest

# Run the container (Default: password-free)
docker run -d \
  -p 3000:3000 \
  -v web-clipboard-data:/app/data \
  --name web-clipboard \
  aichenk/web-clipboard:latest

# Enable password protection (Single-user mode)
docker run -d \
  -p 3000:3000 \
  -e ACCESS_PASSWORD=your_password \
  -v web-clipboard-data:/app/data \
  --name web-clipboard \
  aichenk/web-clipboard:latest

# Multi-user mode (username + password, isolated data)
docker run -d \
  -p 3000:3000 \
  -e ACCESS_PASSWORDS=user1:pass1,user2:pass2,user3:pass3 \
  -e ADMIN_PASSWORD=your-admin-password \
  -v web-clipboard-data:/app/data \
  --name web-clipboard \
  aichenk/web-clipboard:latest
```

Docker uses `GET /api/health` on the configured `PORT` for health checks. No login is required.

### Docker Compose

```yaml
version: "3"
services:
  web-clipboard:
    image: aichenk/web-clipboard:latest
    ports:
      - "3000:3000"
    environment:
      # Single-user mode
      - ACCESS_PASSWORD=your_password
      # Multi-user mode (uncomment to use; seeded into users.json on first run only)
      # - ACCESS_PASSWORDS=user1:pass1,user2:pass2,user3:pass3
      # - ADMIN_PASSWORD=your-admin-password  # enables the /admin console
      # - MIGRATE_DEFAULT_USER=user1  # Migrate single-user data to a specified user
      - EXPIRE_HOURS=168
      - FILE_CLEANUP_INTERVAL_MINUTES=30
    restart: unless-stopped
    volumes:
      - web-clipboard-data:/app/data

volumes:
  web-clipboard-data:
```

### Run Locally

```bash
# Install dependencies
npm install

# Start the service
npm start
```

### Connect the Android app

On Android 9 or later, the app connects to the same server as the web client. No additional service is required.

1. **Install the app.** [Download the latest signed APK](https://github.com/aiChenK/web-clipboard/releases/latest/download/web-clipboard.apk) and install it. If the latest release has no APK yet or you need a debug build, [build locally](./android/README.md#本地构建) or [download a debug build](./android/README.md#github-actions) (instructions in Chinese).
2. **Check the server.** Enter the web address your phone can reach and tap **检测服务器** (Check server). A domain without a scheme defaults to HTTPS. The app does not follow HTTP redirects, so enter the final URL if you use a reverse proxy.
3. **Sign in and save.** Public sites load groups automatically. For a password-protected site, enter the access password. In multi-user mode, enter your username and password. Tap **测试连接并获取分组** (Test connection and load groups), choose a default group for shares from other apps, and save.

On the home screen, tap the photo or file icon next to the text field to pick and upload an attachment. The tabs show message counts. Tap **+** at the end of the tab bar to create a group.

Tap the group label next to the timestamp to move a message. Tap the pencil to edit a note or the chain icon to create a share link. Long-press an image, file, note, or empty space on a message card to select multiple messages.

Open the system share menu in WeChat, your gallery, or a file manager and choose **Web Clipboard**. Switching groups on the home screen leaves the default sharing group unchanged. If that group is deleted, choose a new one in settings and save.

## Environment Variables

| Variable | Description | Default |
|------|------|--------|
| `PORT` | Service port | `3000` |
| `SOCKET_ALLOWED_ORIGINS` | Socket.IO allows only same-origin pages by default. Separate additional origins, such as `https://app.example.com:8443`, with commas. | Empty |
| `ACCESS_PASSWORD` | Single-user mode access password (leave empty for password-free mode) | Empty (No password) |
| `ACCESS_PASSWORDS` | Multi-user seed (Format: `userId:password,...`), imported **only once** when `data/users.json` does not exist | Empty |
| `ADMIN_PASSWORD` | Admin console password; when unset, `/admin` and `/api/admin/*` return 404 (v1.8.0+) | Empty (console disabled) |
| `MIGRATE_DEFAULT_USER` | Migrate single-user data to a specified user (only on multi-user mode first run) | Empty |
| `EXPIRE_HOURS` | Data expiration time (hours) | `168` (7 days) |
| `MESSAGE_PAGE_SIZE` | Messages loaded per page | `30` |
| `SOCKET_SYNC_LIMIT` | Socket initial sync limit | `20` |
| `TEXT_MESSAGE_MAX_LENGTH` | Maximum characters per text message (v1.7.1+) | `100000` |
| `STORAGE_ROOT` | Data root directory | `./data` |
| `FILE_CLEANUP_INTERVAL_MINUTES` | Interval for cleaning up orphan files (minutes) | `30` |
| `SHARE_MAX_EXPIRE_HOURS` | Maximum lifetime of share and file collection links in hours | `168` (7 days) |

See [Site-wide settings](#site-wide-settings) for the settings you can edit in the admin console and their configuration precedence.

## Run Modes

### Single-user Mode

Set a password using the `ACCESS_PASSWORD` environment variable. Data is stored in `data/messages.json` and `data/uploads/`.

### Multi-user Mode

Users are no longer read from environment variables at runtime; they live in `data/users.json` (the single source of truth). On first start the file is seeded once from `ACCESS_PASSWORDS` and written to disk; afterwards the environment variable is ignored.

```
ACCESS_PASSWORDS=user1:pass1,user2:pass2,user3:pass3
```

The instance runs in multi-user mode as long as the user table is non-empty. Sign-in requires **username + password**:

- Username rules: `^[a-z0-9_-]{1,32}$`, normalized to lowercase everywhere, immutable after creation
- Passwords are stored as scrypt hashes with per-user salts — never in plaintext
- Each user's data lives in `data/users/<userId>/messages.json` and `data/users/<userId>/uploads/`

### Admin Console (v1.8.0+)

Set `ADMIN_PASSWORD` and open `/admin` to:

- Create users (optionally migrating leftover single-user data to the new user), reset passwords, enable/disable, delete (optionally purging data)
- Inspect per-user message count, favorites, storage usage and last activity
- Inspect run mode, version, share count, expiration settings and the user-table path
- Edit [site-wide settings](#site-wide-settings)

Admin credentials travel in the `x-admin-password` header and are fully independent from user login. Changes take effect immediately without a restart:

- Password reset / disable / delete immediately drops that user's live connections
- A disabled account gets 403 on login; deleting the last user falls back to single-user mode (requires explicit confirmation and clears all share links)

#### Site-wide Settings

Open the Site-wide Settings (全站设置) section in `/admin` (v1.8.6+). Each setting takes effect as shown below after you save, without a service restart.

| Setting | Built-in default | Allowed values | When it takes effect after saving | Environment variable |
|---------|------------------|----------------|-----------------------------------|----------------------|
| Message retention period | 168 hours (7 days) | Positive integer in hours | At the next expiration cleanup. The service checks every 5 minutes while running | `EXPIRE_HOURS` |
| Default share lifetime | 168 hours (7 days), capped at the maximum share lifetime | 1 hour up to the current maximum share lifetime | Becomes the default when the next share is created | None |
| Maximum share and collection lifetime | 168 hours (7 days) | Positive integer in hours, at least as large as the default share lifetime | Applies to new share and collection links | `SHARE_MAX_EXPIRE_HOURS` |
| Text message length limit | 100,000 characters | Positive integer in characters | The server uses this limit for the next text message submission | `TEXT_MESSAGE_MAX_LENGTH` |
| Single-file upload limit | 100 MiB | At least 1 MiB, with a safe integer byte count | Applies to the next upload on the main page or through a collection link. The main page displays the new limit in real time | None |
| Disable new shares | Off | On or off | Immediately hides the option to create a share, and the API rejects new share requests | None |
| Require a share password | Off | On or off | The share dialog immediately requires a password, and the API rejects new shares with a blank password | None |
| Allow file collection | On | On or off | Turning this off blocks new links and uploads and immediately closes active collection links. Turning it back on leaves those links closed | None |
| Require a collection password | Off | On or off | Applies to new and recreated collection links | None |
| Item count per collection link | 50 items | Positive integer | Each text message, image, or file counts as one item. You can lower the limit when creating or recreating a link | None |
| Total size per collection link | 500 MiB | At least 1 MiB, with a safe integer byte count | The total includes UTF-8 text bytes and original file sizes. You can lower the limit for new or recreated links | None |
| Message page size | 30 messages | 1–100 messages | When the main page next loads its initial messages, search results, or older messages | `MESSAGE_PAGE_SIZE` |
| Initial WebSocket sync limit | 20 messages | 1–100 messages | On the next connection in single-user mode, or the next join of the user's room in multi-user mode | `SOCKET_SYNC_LIMIT` |
| Orphan file cleanup interval | 30 minutes | 1–35,791 minutes | Changing the interval cancels the old timer and starts a new one from the time of the save | `FILE_CLEANUP_INTERVAL_MINUTES` |

Enter whole numbers for numeric settings. The validation limit for values listed as positive integers is JavaScript's maximum safe integer, `9007199254740991`. The text length setting controls server-side validation. The main page's text box has a `maxlength` of `100000`.

To allow files up to 1 GiB, set the single-file upload limit to `1024`. Collection links also enforce their remaining quota. If you use a reverse proxy, allow enough space for the entire request, including the file, thumbnail, and form fields.

**Third-party clients** can send text messages (`type: "text"`) to `POST /api/messages` with a JSON body up to 10 MiB. For images and files, send `multipart/form-data` to `POST /api/messages/upload` with the original in `file` and `type` set to `image` or `file`. Images can include a `thumbnail`. If login protection is enabled, include the `x-access-password` header when uploading. Multi-user mode also requires `x-user-id`.

Shortening the retention period prompts for confirmation. The next cleanup removes expired, non-favorite messages along with their attachments and shares. Favorite messages are retained. If both share switches are on, Disable new shares takes precedence. Existing links continue to use their original expiration times and access passwords.

From highest to lowest, configuration precedence is **`<STORAGE_ROOT>/settings.json` → corresponding environment variable → built-in default**. The service reads the file at startup from `./data/settings.json` by default. If the file is missing, or an older file lacks a setting added later, the service uses the corresponding environment variable or built-in default. Saving in the admin console writes every setting in the form. The service uses those saved values after a restart.

### Migration from Single-user to Multi-user

Two options:

1. **CLI**: set `MIGRATE_DEFAULT_USER`; `data/messages.json` and `data/uploads/` are migrated at startup
2. **Admin console**: tick "migrate existing single-user data" when creating the first user

```bash
docker run -d \
  -p 3000:3000 \
  -e ACCESS_PASSWORDS=user1:pass1,user2:pass2 \
  -e ADMIN_PASSWORD=your-admin-password \
  -e MIGRATE_DEFAULT_USER=user1 \
  -v web-clipboard-data:/app/data \
  --name web-clipboard \
  aichenk/web-clipboard:latest
```

Without migration, single-user data stays on disk but is never read.

## Usage Instructions

1. **Access / Login** — Password-free sites open directly. Enter the access password in single-user mode or your username and password in multi-user mode. You can choose the session duration (30 days by default). Refreshing the page does not extend it. Sign in again after a server restart or container replacement.
2. **Send Text**: Type in the input box, press Enter or click "Send"; supports markdown code and link highlighting.
3. **Copy and paste** — Click “Copy” or “Copy Link” below a message. On phones, the copy and file download buttons appear at the bottom right of each message. To paste text, click the clipboard icon or press `Ctrl/Cmd + V` anywhere on the page.
4. **Send images and files** — Paste a screenshot or click the image icon to choose pictures. Use the paperclip to upload images, audio, video, or other files. On phones, the toolbar sits above the text box.
5. **Media Actions**: Click images to preview full size, copy thumbnails or original images with one click; audio/video can be played inline within cards.
6. **Search & Filter**: Type keywords in the top search bar for instant search, or click category pills (Text/Image/Video/File) to browse.
7. **Notes and groups**: Click the pencil icon to add or edit a note, or click an existing note to edit it. Once you’ve created a group, hover over or click “分组” or the current group name on a message to move it.
8. **Share Messages**: Click "Share" to create a link with optional passwords and expiration; manage them in "My Shares".
9. **Batch actions** — Click "Multi-select" next to the search bar. Nothing is selected initially. Check the messages you want and choose an action from the bottom bar, under "More" on narrow screens. **Batch deletion is permanent.** Confirming deletes all selected messages and their attachments, including favorites and messages in groups that never expire. Related share links stop working.
10. **Stitch images** — Select at least two images and no other message types, then click "Stitch Images". The preview follows your selection order. Adjust the order and layout, then copy or download the PNG. The originals stay unchanged and the app does not send the result as a message.
11. **Manage & Logout**: On desktop, hover over a message and click the trash icon to the left of the star to delete it immediately. On touchscreens and narrow screens, the icon is always visible and deletion requires confirmation. Deletion is permanent. Open Settings in the upper right to check the upload limit, clear the local cache, clear unfavorited messages, or sign out in password-protected mode. The confirmation shows the scope and how many messages will be deleted and kept.

### Collect Files

1. Click **Collect Files** (收文件) at the bottom of the main page. Optionally add a name and instructions, choose a destination group, and adjust the limits. Links default to 24 hours, capped by the site maximum. Each account can have 10 active links. Single-user mode shares those 10 slots.
2. Copy the link and send any access password separately. Guests can enter a nickname, type or paste text, paste images, and select or drop files. They can edit the text, preview images, or remove items before clicking **Start Sending** (开始发送). Keep the page open while sending. The recipient gets the text as a separate message they can copy. Guests can retry individual failed or canceled items. Each successful submission counts toward the limits, including duplicates.
3. Open **My Shares → Collected Files** (我收取的) to check usage, copy a link, close it early, or create a new link from its settings. **View Content** (查看内容) shows the remaining messages for that link, including hidden favorites and grouped messages. While filtering by source, use multi-select to delete messages. Clear Unfavorited is hidden.

On a phone, long-press the text area to paste or tap **Paste** (粘贴). The button requires a compatible browser and a secure context (usually HTTPS). Your device may ask for permission. If you can't paste an image, select it from your photo library or take a photo.

Ended links stay in the list for seven days. Removing a record keeps the messages. Deleting a message does not restore quota. Disabling an account or deleting a destination group closes its active links. Switching between single-user and multi-user mode clears all collection links, history, and usage.

**Password-free sites** — A collection password protects only the submission page. Anyone who can open a password-free main page can view and manage the content received.

## Risk Warning for Sharing Feature

> **Important Security Warning**

- **Link Leakage Risk**: Once a shared link is generated, anyone with access to the link can view the shared content. Share with caution and avoid sending links to untrusted parties.
- **Password Protection Limitations**: Shared passwords use simple verification and are not stored with encryption. Do not use important passwords; a unique, dedicated password for sharing is recommended.
- **Message Dependency**: Shares rely on the existence of the original message. If the original message is deleted, the shared link will expire.
- **No Access Audit**: Sharing visits do not log visitor identity, making it impossible to audit who accessed the shared content.
- **Content Forwarding Risk**: Shared content can be copied, downloaded, or screenshot and forwarded. Do not share sensitive or confidential information.

**Recommendations**:
- Share non-sensitive content only
- Set shorter expiration times
- Set passwords for important shares
- Clean up unneeded shares regularly in "My Shares"

## Changelog

[Latest release](https://github.com/aiChenK/web-clipboard/releases/latest) · [All releases](https://github.com/aiChenK/web-clipboard/releases) · [Full changelog](CHANGELOG.md)

The web client, server, and Android app share one changelog. Add a `## X.Y.Z（YYYY-MM-DD）` section at the top of `CHANGELOG.md` and push the matching `vX.Y.Z` tag. GitHub Actions validates and extracts the release notes, prepares the APK, and verifies its signature before building and pushing the Docker images. Once the push succeeds, the workflow creates a release with the verified notes and APK and marks it as Latest. The asset label includes the Android version, for example `web-clipboard-android-v1.0.0.apk`. The downloaded file keeps the name `web-clipboard.apk`.

For Android-only changes, publish a patch release of the project. The Android app keeps its own version number. When the app version is unchanged, the workflow reuses the signed APK from the previous stable release. See [Android versioning and signing](android/README.md#github-actions).

## Tech Stack

- Server: Node.js + Express 5
- Web: HTML, CSS, and vanilla JavaScript (ES modules)
- Android: Kotlin + Jetpack Compose
- Real-time sync: Socket.IO

## License

MIT
