# Upgrading from JSON to SQLite

[Project home](../../README_EN.md) · [简体中文](./README.md)

When you upgrade from 1.x to 2.0, the server imports existing data on first start. **Stop the old server and back up your data before starting the new version.** The automatic migration backup excludes attachments. For a fresh installation, follow the [quick start](../../README_EN.md#quick-start).

## Before upgrading

1. Record the old image tag or code version and keep the deployment settings. Stop the old instance and disable automatic restarts. Run only one server process per data directory.
2. Copy the entire `STORAGE_ROOT` directory, including hidden files, to a separate location. The default is `data/` or `/app/data` in Docker. Include any external `USERS_FILE` and `UPLOAD_ROOT` in the same backup. Check that the backup is readable.
3. Use a writable local volume with file locking. Allow space for the legacy backup, the database and any attachment transfers. When running from source, use Node.js 22.x starting at 22.16.0, or Node.js 24 or later.

## Start and verify

**Check these settings before the first start.**

- **Pre-1.8 multi-user installations** — If the old version used `ACCESS_PASSWORDS`, recorded `multi` in `.mode` and never created an account file, set `IMPORT_PRE_1_8_USERS=1` and keep the original credentials. Remove the flag after verification. For 1.8 and later, restore the original `USERS_FILE` mount or backup if missing. Never use the flag to replace a missing account file.
- **Reverse proxies** — Check the public scheme, hostname and port against the [reverse proxy instructions](../../README_EN.md#reverse-proxy). Verify browser sign-in and real-time connections after upgrading. Purge any previously cached `/api/share/*/image` responses from your proxy.

1. Start the new version with the original data directory, mounts and environment variables. The storage upgrade does not require `MIGRATE_DEFAULT_USER`. That variable [transfers single-user history to a specific account](../../README_EN.md#migrate-from-single-user-to-multi-user-mode). Switching between single-user and multi-user modes clears all shares, collection links, collection history and usage.
2. The server backs up the old files, imports records in batches, reads them back for verification, synchronizes the mode and removes expired messages and orphaned attachments before listening for requests. The first start may take longer on large volumes.
3. Review the logs and `backups/json-v1/<batch>/manifest.json`. Check that `verified` is `true`. Review counts, missing attachments and messages moved out of missing groups. The manifest reflects the data before startup cleanup.
4. Before routing traffic to the server, check that `GET /api/health` returns 200. Verify sign-in, site settings, message history, attachment downloads, shares and remaining collection quotas.

## Data directory and routine backups

Paths are relative to `STORAGE_ROOT`. For a routine backup, stop the server and copy the entire volume and any external attachments together. Copying only the live database can miss committed changes. Restrict access to the database and backups. They contain password hashes and private data. Legacy files may also contain plaintext share passwords.

| File or directory | Purpose after migration |
| --- | --- |
| `clipboard.db`, `.storage-format` | Live database and format marker. Keep both together. |
| `clipboard.db-wal`, `clipboard.db-shm` | SQLite manages these files. Leave them in place when present. |
| `uploads/` or custom `UPLOAD_ROOT` | Single-user attachments. |
| `users/<userId>/uploads/` | Per-user attachments. Keep the parent `users/` directory. |
| `temp/` | Upload staging area. |
| `backups/json-v1/<batch>/` | Legacy files and verification manifest. Excludes attachments. |
| `clipboard.db.migrating*`, `.upload-transfer.json`, `.upload-transfer.committed.json` | Recovery files. Keep them after an interrupted migration or transfer. |

After migration, the server stops reading and writing the old `users.json` (or custom `USERS_FILE`), `settings.json`, `.mode`, root and per-user `messages.json`, `shares/` and `collections/`. Deleting an account leaves those copies intact. Archive them offline after verifying that you can restore an independent backup.

## Interrupted or failed migration

- **Interrupted import** — Keep the temporary database, manifests and backups. Restart the new version with the original files and mounts unchanged. If the logs report corrupt input, restore the pre-upgrade snapshot in a separate directory, fix the input and retry.
- **Interrupted attachment transfer** — Keep all `.upload-transfer*.json` files and both directories. Restart with the original mounts. If source cleanup is pending, the target account already owns the data. Correct the source permissions and restart without repeating the transfer.
- **Missing or corrupt database** — Restore the database, format marker and attachments from the latest complete backup. Changes made after that backup may be lost. Never delete `.storage-format` to trigger another import.

## Roll back to an older version

**Rolling back to 1.x requires the full pre-upgrade backup.** You will lose any changes made after the upgrade, including deletions. Never point the old server at the migrated data directory. The legacy JSON files may no longer match the attachments.

1. Stop the new server. Save a separate copy of the current data volume and external attachments in case you need to restore 2.x.
2. Restore the full pre-upgrade backup to a separate directory. Include hidden files, the external account file and any external attachments from the same point in time. Point `STORAGE_ROOT`, `USERS_FILE` and `UPLOAD_ROOT` at the restored copies.
3. Start the original version with its previous deployment settings. Verify sign-in, settings, messages, attachments, shares and remaining collection quotas. Accounts disabled or links revoked after the upgrade may be active again. Review them before routing traffic to the server.
