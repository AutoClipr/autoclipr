#!/usr/bin/env bash
# Back up the k3s datastore (PostgreSQL db "k3s") plus the server token and secrets-encryption
# files, encrypt the bundle with age, and upload it to the homelab S3 bucket.
#
# Installed at /usr/local/sbin/k3s-datastore-backup.sh, run by k3s-datastore-backup.timer.
# Reads:
#   /etc/k3s-backup/s3.env            AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (root-only, not in repo)
#   /etc/k3s-backup/age-recipient.txt age public key (the private key is kept off the node)
set -euo pipefail
umask 077

BUCKET="autoclipr-k3s-datastore-backups"
ENDPOINT="http://redmatter.fun:9000"
ENV_FILE="/etc/k3s-backup/s3.env"
RECIPIENT="/etc/k3s-backup/age-recipient.txt"
K3S_SERVER="/var/lib/rancher/k3s/server"

WORK="$(mktemp -d /var/backups/k3s-backup.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

set -a
. "$ENV_FILE"
set +a
export AWS_DEFAULT_REGION="us-east-1"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
stage="$WORK/stage"
mkdir -p "$stage"

# Datastore dump. Runs as the postgres OS user over the local socket (peer auth), no password needed.
runuser -u postgres -- pg_dump -Fc -d k3s > "$stage/k3s-datastore.dump"

# Token and secrets-encryption state needed to restore the datastore's encrypted Secrets.
install -m 600 "$K3S_SERVER/token" "$stage/token"
install -m 600 "$K3S_SERVER/cred/encryption-config.json" "$stage/encryption-config.json"
install -m 600 "$K3S_SERVER/cred/encryption-state.json" "$stage/encryption-state.json"

tar -C "$stage" -czf - . | age -R "$RECIPIENT" -o "$WORK/k3s-datastore-$ts.tar.gz.age"

aws s3 cp "$WORK/k3s-datastore-$ts.tar.gz.age" \
  "s3://$BUCKET/k3s-datastore-$ts.tar.gz.age" \
  --endpoint-url "$ENDPOINT"

echo "uploaded k3s-datastore-$ts.tar.gz.age"
