# SQLite backup, retention and offline restore

> 日期：2026-11-30
> 状态：备份/保留/离线恢复首版

## 1. Online backup

The control plane creates consistent SQLite snapshots with:

```sql
VACUUM INTO ?
```

Use:

```sh
she store backup
```

or:

```text
POST /v1/admin/store-backup
```

The backup is written under:

```text
<SHE_STATE_HOME>/backups/she-<timestamp>.db
```

Backup files use mode `0600`.

## 2. Retention

Control plane env:

```text
SHE_BACKUP_RETENTION=10
```

Only the newest N `she-*.db` files in the backup directory are kept. Older files are removed
after each successful backup.

## 3. Offline restore

Browser/control-plane restore is intentionally not exposed while core is running. Stop companion/core first, then:

```sh
node scripts/restore-store.mjs \
  --backup /path/to/she-<timestamp>.db \
  --db "$SHE_HOME/state/she.db" \
  --yes
```

The script:

1. verifies the backup with `PRAGMA integrity_check`;
2. creates a `she.db.safety-<timestamp>` copy of the current database;
3. copies the backup into place with mode `0600`;
4. removes stale `-wal` / `-shm` sidecars;
5. prints the verification commands.

After restore:

```sh
she status
she store integrity
she store stats
```

## 4. Safety rules

- Never copy a live WAL database file manually.
- Never restore while core/companion is running.
- Keep the safety copy until `integrityReport()` and core health are clean.
- Backups contain prompts, events and artifacts metadata; protect them as sensitive local data.
