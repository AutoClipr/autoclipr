# k3s node rebuild plan

Target: clean VPS `master.autoclipr.com` (155.133.198.137), reinstalled by Contabo on NVMe with 100 GB.

This plan is untracked (not committed). It contains no secrets.

## Decisions

| Item | Decision |
|---|---|
| Login user | `admin` with sudo, SSH key only |
| Root access | Root password is given once for first login. Root SSH login is disabled afterwards. |
| Data to keep | None from the old node. Gitea is restored from the laptop backup. |
| Datastore | Local PostgreSQL 17 on the node, listening on 127.0.0.1:5432, database `k3s`, role `k3sadmin`. Same as before. No Aiven. |
| Supabase data | Starts empty. New JWT, keys and DB password are generated. |
| Supabase Auth site URL | `GOTRUE_SITE_URL=https://app.autoclipr.com`, with a matching `GOTRUE_URI_ALLOW_LIST` |
| Redis | Reinstalled, no password, empty, ClusterIP only |
| Self-hosted registry | Reinstalled, no auth, empty, ClusterIP only |
| Public endpoints | `git.autoclipr.com` (Gitea), `studio.autoclipr.com` (Supabase Studio), RustFS console, `supabase.autoclipr.com` (API), `app.autoclipr.com` (web app) |
| Kubernetes API | Open to the internet on 6443/tcp (changed at your request on 2026-11-22). Still reachable through the SSH tunnel. |

## DNS (before the cluster is up)

- `app.autoclipr.com` A record to 155.133.198.137. Required for the Auth redirect and cert issuance.
- `supabase.autoclipr.com`, `studio.autoclipr.com`, `git.autoclipr.com`, and the RustFS console hostname must point to 155.133.198.137.
- Let's Encrypt HTTP-01 needs port 80 reachable, so ufw must allow 80.

## Phase 1: Base OS, user, SSH, firewall

1. First login as root with the password. Update packages.
2. Create user `admin`, add to sudo, install the SSH public key from `~/.ssh/contabo_vps.pub`.
3. Test `ssh -i ~/.ssh/contabo_vps admin@155.133.198.137` in a second session. Do not continue until it works.
4. Harden SSH: `PermitRootLogin no`, `PasswordAuthentication no`. Reload SSH.
5. Firewall (ufw):
   ```bash
   sudo apt-get install -y ufw
   sudo ufw default deny incoming
   sudo ufw default allow outgoing
   sudo ufw allow 22/tcp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   # k3s pod and service networks (required by k3s docs with ufw enabled)
   sudo ufw allow from 10.42.0.0/16 to any
   sudo ufw allow from 10.43.0.0/16 to any
   sudo sed -i 's/^DEFAULT_FORWARD_POLICY="DROP"/DEFAULT_FORWARD_POLICY="ACCEPT"/' /etc/default/ufw
   sudo ufw enable
   sudo ufw status verbose
   ```
   - `DEFAULT_FORWARD_POLICY=ACCEPT` is required so k3s pod traffic is not dropped.
   - Open 6443 from anywhere, at your request: `sudo ufw allow 6443/tcp comment "k8s API (public)"`. The API still requires client certificates. The SSH tunnel also still works.
6. Longhorn prerequisites (from the Longhorn 1.13.0 install requirements):
   - Tools that must exist: `bash`, `curl`, `findmnt`, `grep`, `awk`, `blkid`, `lsblk`. (`findmnt`, `blkid` and `lsblk` come from `util-linux`.)
   - Data engine V1 (default): `open-iscsi`, with `iscsid` running. Load `iscsi_tcp` before `iscsid` starts: `sudo modprobe iscsi_tcp`, and persist it in `/etc/modules-load.d/longhorn.conf`. Do not use open-iscsi 2.1.12, which causes attach failures. Use 2.1.11 or earlier, or 2.1.13 or later.
   - Host filesystem: ext4 or XFS for `/var/lib/longhorn`.
   - RWX volumes and backups (NFS): install `nfs-common`. RWX needs NFSv4.1. Check kernel support with `grep CONFIG_NFS_V4 /boot/config-$(uname -r)`, including `_4_1`.
   - Encryption, only if used: `cryptsetup` (LUKS2) and `dmsetup`.
   - Multipath: the docs give no hard requirement. Preflight warns if `multipathd` is running. Disable it unless something needs it.
   - Mount propagation must be enabled. k3s has it by default.
   - Longhorn components run as root and privileged. Nothing to change.
   - Not needed: V2 data engine (SPDK) requirements such as hugepages, VFIO, and `nvme-tcp`. We're using V1.
   - Check the environment with `longhornctl`, not `environment_check.sh`. Download it for v1.13.0 and run `./longhornctl check preflight`. Fix every failure before installing. Install with `longhornctl --kubeconfig ~/.kube/config --image longhornio/longhorn-cli:v1.13.0 install preflight` only if the check asks for it.
7. Enable time sync and unattended security updates.

## Phase 2: PostgreSQL and k3s

### 2a. PostgreSQL (datastore)

1. Install PostgreSQL 17 from the Debian/Ubuntu repo. Use the same major version as before.
2. `postgresql.conf`: `listen_addresses = 'localhost'`. Keep it off the network. Port 5432 stays closed in ufw.
3. Create role `k3sadmin` with a new password, and database `k3s` owned by `k3sadmin`. Use the same names as before, since the rebuild doesn't restore data.
4. Store the connection string in `/etc/systemd/system/k3s.service.env`, mode 600, root:root. Set `K3S_DATASTORE_ENDPOINT=postgres://k3sadmin:<pw>@127.0.0.1:5432/k3s?sslmode=disable`. Do not put the password in the unit file.
5. Tune for the NVMe disk after the first k3s start, based on measured load. Don't change the defaults before then.

### 2b. k3s

1. Install a pinned k3s version that runs Kubernetes 1.34 or later. Longhorn 1.13.0 requires it. Keep the bundled Traefik and CoreDNS.
   - Hardware minimum for a server is 2 cores and 2 GB RAM. For a server with 0–350 agents, k3s sizing is 2 cores and 4 GB. Our stack (k3s, PostgreSQL, Longhorn, Supabase, Gitea, RustFS) needs more than the minimum. I'd target at least 4 cores and 8 GB. Confirm the new VPS's specs before installing.
   - The embedded-disk recommendation is SSD. The NVMe disk meets it.
2. Split the settings between two places:
   - `/etc/rancher/k3s/config.yaml` (root:root, 644) for non-secret options:
     ```yaml
     write-kubeconfig-mode: "0600"
     tls-san:
       - master.autoclipr.com
       - 155.133.198.137
     ```
     `127.0.0.1` is already in the server certificate by default, so the SSH tunnel works without extra SANs.
   - `/etc/systemd/system/k3s.service.env` (mode 600) for the datastore endpoint, which contains the password. Pass it as `K3S_DATASTORE_ENDPOINT`, or as `--datastore-endpoint="${K3S_DATASTORE_ENDPOINT}"` in the unit, as before.
   - Keep the bundled components enabled. Don't pass `--disable` unless we decide to.
   - Consider `secrets-encryption: true` in `config.yaml`. This encrypts Secrets at rest in the PostgreSQL datastore. It's a decision for you before the first start, because it's hard to change later.
3. Copy the admin kubeconfig to the laptop, per the k3s cluster-access docs:
   - On the node: `sudo cat /etc/rancher/k3s/k3s.yaml` (the source file, not a copy you keep on the node).
   - On the laptop: save it as `~/.kube/k3s-vps.yaml` (mode 600). Change the `server:` field to `https://127.0.0.1:6443`, since we reach the API through the SSH tunnel. Do not change the certificates.
   - k3s rewrites this file on every start, so the laptop copy must be refreshed after any k3s restart. Refresh it when the tunnel fails with certificate errors.
   - Use it with `export KUBECONFIG=~/.kube/k3s-vps.yaml` or `kubectl --kubeconfig ~/.kube/k3s-vps.yaml`.
   - The tunnel must be open: `ssh -L 6443:127.0.0.1:6443 admin@155.133.198.137`.
4. Check: `kubectl get nodes` is Ready, bundled pods are Running, and `k3s` tables exist in the `k3s` database.

## Phase 3: Components, in order

Check pods and events after each step before continuing.

1. **Longhorn 1.13.0 (via HelmChart).** Run `longhornctl check preflight` first (Phase 1, step 6) and fix any failure.
   - Write `longhorn.yaml` as a `helm.cattle.io/v1` `HelmChart` in `kube-system`:
     - `spec.repo: https://charts.longhorn.io`, `spec.chart: longhorn`, `spec.version: 1.13.0`
     - `spec.targetNamespace: longhorn-system`, `spec.createNamespace: true`
     - `spec.valuesContent` for `defaultSettings` (default data path `/var/lib/longhorn`), and set `longhorn` as the default StorageClass.
   - Apply it through the k3s manifests directory (`/var/lib/rancher/k3s/server/manifests/`), so the bundled helm-controller installs it. Check the k3s docs page for placement; it doesn't state the rule.
   - Remove the default flag from `local-path`. Test that a PVC binds.
2. **cert-manager (via HelmChart).** Write `cert-manager.yaml` as a `HelmChart` in `kube-system`:
   - `spec.repo: https://charts.jetstack.io`, `spec.chart: cert-manager`, pinned `spec.version`
   - `spec.targetNamespace: cert-manager`, `spec.createNamespace: true`
   - `spec.valuesContent` with `crds: { enabled: true }` so CRDs install with the chart. Check the chart's values for the pinned version.
   - Apply it through the manifests directory, as in step 1. Then apply `k8s/cluster/letsencrypt-issuer.yaml` and confirm `letsencrypt-prod` is Ready.
3. **Namespaces and Secrets.** Create `rustfs`, `redis`, `gitea`, `supabase`, `autoclipr`. Create new secrets. `rustfs-credentials` and `studio-basic-auth` are new, with new values.
4. **RustFS.** Apply `k8s/platform/rustfs.yaml`. Check the console is reachable only through the ingress on 443.
5. **Redis.** Apply `k8s/platform/redis.yaml`. Confirm no password and no ingress or NodePort.
6. **Self-hosted registry.** Apply the registry manifest from the repo. Confirm ClusterIP only.
   - Pushing from the laptop or CI needs a route to the registry. Keep it internal. Use `kubectl port-forward` or the SSH tunnel, and don't open the port in ufw.
   - Pulling by k3s (containerd) needs `/etc/rancher/k3s/registries.yaml`. It's read at k3s startup, so restart k3s on the node after changing it. Example for the plain-HTTP, no-auth registry:
     ```yaml
     mirrors:
       <registry-host>:<port>:
         endpoint:
           - "http://<registry-host>:<port>"
     ```
     No `configs` section is needed, since there's no TLS and no auth. Use the `http://` prefix. Without it containerd defaults to HTTPS.
   - Gotcha: containerd runs on the host, not in the pod network, so it can't resolve `*.svc.cluster.local` names. Use the registry's ClusterIP address, or a NodePort on 127.0.0.1, as `<registry-host>`. Check which works before writing the file.
   - Pods pull images through this same mirror. No `imagePullSecrets` are needed, since the registry has no auth.
7. **Gitea.** Apply `k8s/platform/gitea.yaml`. Scale to 0. Copy `gitea-data` from `~/backups/gitea/gitea-data-20261119-091220.tar.gz` into the new PVC with a helper pod. Scale to 1. Check `git.autoclipr.com` loads and the repos are present.
8. **Supabase operator.** Install `v0.8.4` into `supabase-operator`. Confirm CRDs exist and the controller is Ready.
9. **Supabase components.**
   - Create the Project from `project.sample.yaml` as `project.yaml`, with new secrets.
   - Apply `components.yaml`. The Auth CR uses `GOTRUE_SITE_URL=https://app.autoclipr.com`. Update the allow list to match.
   - Apply `ingress.yaml`, `studio-ingress.yaml`, `studio-basic-auth.yaml`.
10. **Supabase database.** Empty. Run the app migrations from `supabase/` in order (001, 003 to 031). Skip the redundant `002_youtube_channels.sql` and `RUN_youtube_channels.sql`. Create storage buckets `videos`, `clips`, `exports`, `avatars`.
11. **App.** Apply `k8s/app/*` with a filled `k8s/app/secret.yaml`. Keep that file out of git.

## Phase 4: Verification

- `kubectl get pods -A`: everything Running and Ready. Probe warnings in the first 10 minutes are a concern.
- `https://git.autoclipr.com` loads. Repos are present.
- `https://studio.autoclipr.com` asks for basic auth, then loads Studio.
- `https://supabase.autoclipr.com/rest/v1/` returns 401 without a key. `/storage/v1/status` returns 200.
- `https://app.autoclipr.com` loads. Auth redirect goes to `app.autoclipr.com`.
- `ss -tlnp` on the node: Redis and registry listen only on ClusterIP, not on 0.0.0.0.
- Node load is well below the 20+ seen before the rebuild.

## Phase 5: Cleanup

- Rotate the git remote password. It was printed in this session.
- Delete the Aiven `k3s` database and the `avnadmin` and `k3sadmin` roles there, or the whole Aiven service if it's not needed.
- Keep the Gitea backup on the laptop.
- Remove the old local `~/.aiven-pg.env` on the laptop if it was copied there.

## Open items

- Confirm DNS for `app.autoclipr.com` before Phase 3, step 9.
- Confirm the Redis and registry manifests in the repo have no ingress or NodePort (checked in Phase 3, steps 5 and 6).
- Pinned versions for k3s, Longhorn, cert-manager, and the Supabase operator: use the versions from the old cluster, which are listed in the repo or recorded in the README snapshot.
