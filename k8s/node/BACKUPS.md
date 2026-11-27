# Backups

The k3s datastore backup runs on the k3s node and uploads to the homelab S3 at `http://redmatter.fun:9000`.

| What | How it runs | Schedule (UTC) | Destination |
| --- | --- | --- | --- |
| k3s datastore, server token, secrets-encryption state | systemd timer `k3s-datastore-backup.timer` on the node | 00:00, 06:00, 12:00, 18:00 | `s3://autoclipr-k3s-datastore-backups/` |

Gitea data is backed up with Longhorn backups, not with a separate job. The k3s datastore backup has no retention rule, so its objects accumulate until someone deletes them.

## Secrets and keys (never in this repo)

| Item | Where it lives |
| --- | --- |
| S3 access key and secret (homelab) | Node file `/etc/k3s-backup/s3.env` (root, mode 600). Copied from the Longhorn backup target secret `longhorn-s3-backup`. |
| age public key (encryption) | Node file `/etc/k3s-backup/age-recipient.txt`. Also in `~/.config/k3s-backup/age-recipient.txt` on the admin Mac. |
| age private key (decryption) | **Only** `~/.config/k3s-backup/age-key.txt` on the admin Mac (mode 600). Keep a second copy in a password manager. Without it the datastore backups cannot be decrypted. |

## k3s datastore backup

Source files: `k8s/node/k3s-datastore-backup.sh`, `k8s/node/k3s-datastore-backup.service`, `k8s/node/k3s-datastore-backup.timer`. Installed on the node as `/usr/local/sbin/k3s-datastore-backup.sh`, `/etc/systemd/system/k3s-datastore-backup.{service,timer}`.

Each run:
1. `pg_dump -Fc k3s` as the `postgres` OS user over the local socket. The k3s datastore is the PostgreSQL database `k3s`.
2. Copies `/var/lib/rancher/k3s/server/token`, `cred/encryption-config.json` and `cred/encryption-state.json`.
3. Packs the four files into a tarball and encrypts it with age to the public recipient.
4. Uploads `k3s-datastore-<timestamp>.tar.gz.age` to `s3://autoclipr-k3s-datastore-backups/`.

The bundle contents:
- `k3s-datastore.dump`: the cluster state. Secrets inside it are encrypted with the key in `encryption-config.json`.
- `token`: the server token.
- `encryption-config.json` and `encryption-state.json`: needed to decrypt Secrets in the dump.

Check the timer and logs:
```
sudo systemctl list-timers k3s-datastore-backup.timer
sudo journalctl -u k3s-datastore-backup.service -n 50
sudo systemctl start k3s-datastore-backup.service   # run now
```

Decrypt and inspect a bundle on the admin Mac. Download it first, then:
```
age -d -i ~/.config/k3s-backup/age-key.txt -o bundle.tar.gz <downloaded-file>.tar.gz.age
tar -tzvf bundle.tar.gz
```

### Restore outline

Restore only onto a node that has been rebuilt from `k8s/node/REBUILD-PLAN.md`, or after the datastore is lost. This procedure has not been run end to end. Only the decryption and the dump table of contents have been tested.

1. Stop k3s: `sudo systemctl stop k3s`.
2. Decrypt the bundle and extract it to a temporary directory.
3. Restore the database: `pg_restore -c -d k3s k3s-datastore.dump` as the `postgres` user. Check that the `k3s` database is empty or matches the dump before running it.
4. Put the files back: `token` to `/var/lib/rancher/k3s/server/token`, and the two JSON files to `/var/lib/rancher/k3s/server/cred/`. Keep owner root and mode 600.
5. Start k3s: `sudo systemctl start k3s`. Check `kubectl get nodes` and that the workloads come back.

## Open items

- No retention rule on `autoclipr-k3s-datastore-backups`. Add one before storage costs matter.
- The node job uses the same S3 keys as the Longhorn backup target, so those keys can reach every bucket on the homelab S3. A dedicated key limited to `autoclipr-k3s-datastore-backups` would be safer.
- The Supabase Postgres database (`db-0` in namespace `supabase`) has no backup yet.
- Gitea relies on Longhorn backups. Confirm that the Longhorn recurring backup for the `gitea-data` volume is configured.
- The restore outline for the k3s datastore is untested.
