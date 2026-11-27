# Kubernetes manifests

Manifests and host config for the k3s node at `155.133.198.137`. Grouped by role, so you can tell at a glance what a file is for and what depends on what.

## Layout

| Directory | Contents | Namespace(s) |
|---|---|---|
| `cluster/` | Cluster-wide prerequisites. The Let's Encrypt `ClusterIssuer`. | cluster-scoped |
| `platform/` | Shared services that the app and Supabase depend on: RustFS, Redis, the container registry, Gitea. `postgres.yaml` is not deployed; the app uses Supabase's `db`. | `rustfs`, `redis`, `registry`, `gitea` |
| `supabase/` | Self-hosted Supabase stack (hand-written, no operator). Numbered in apply order. | `supabase` |
| `app/` | AutoClipr workloads (`web`, `api`, `workers`), ingress, and the image build jobs in `app/build/`. Applied with `kubectl apply -k k8s/app`. | `autoclipr`, `autoclipr-build` |
| `secrets/` | Templates (`*.example.yaml`) for every Secret. Copy, fill in, and never commit the filled copy. | per template |
| `node/` | Host-side config that is not a Kubernetes object: k3s unit and config, registry mirror, datastore backup scripts, and the rebuild and backup runbooks. | host filesystem |

Helm-managed components (Longhorn, cert-manager) are installed from `HelmChart` resources that live on the node, not in this repo. See `node/REBUILD-PLAN.md`.

## Apply order

This follows `node/REBUILD-PLAN.md`. Check pods and events after each step.

1. Longhorn and cert-manager (`HelmChart`s, on the node).
2. `cluster/letsencrypt-issuer.yaml`.
3. Namespaces and secrets (from `secrets/`).
4. `platform/rustfs.yaml`.
5. `platform/redis.yaml`.
6. `platform/registry.yaml`.
7. `platform/gitea.yaml`.
8. Supabase: `kubectl apply -f k8s/supabase/` (numbered files, in order).
9. The app: `kubectl apply -f k8s/app/build/*.yaml` for the image jobs, then `kubectl apply -k k8s/app`. See `app/README.md`.

## Conventions

- **Filenames.** Each manifest is a single resource or a single component. Numbered prefixes (`supabase/NN-*.yaml`) set apply order where it matters.
- **Secrets.** Real values never go in tracked files. Templates live in `secrets/`. Filled copies are git-ignored (see `.gitignore`).
- **Build jobs.** `app/build/` is applied by hand. It is not in `app/kustomization.yaml`, so a routine `kubectl apply -k` does not re-run builds.

## Live state

Checked read-only against the cluster on 2026-11-25 (`kubectl get`, `kubectl diff`). No changes were applied.

What matches the repo:

- Namespaces: `autoclipr`, `autoclipr-build`, `cert-manager`, `gitea`, `longhorn-system`, `redis`, `registry`, `rustfs`, `supabase`.
- `cluster/letsencrypt-issuer.yaml`, `platform/redis.yaml`, `platform/rustfs.yaml`, `platform/registry.yaml`: no diff.
- `app/`: no functional diff. Only a label on the namespace.
- Images `autoclipr/{api,web,workers}:master` are in the registry.

What differs:

- **`platform/postgres.yaml` is not deployed.** The app uses Supabase's `db` instead.
- **`supabase/36-studio-ingress.yaml`:** the `studio-http` Ingress is not applied.
- **`supabase/` config:** the repo's `GOOGLE_CLIENT_ID` is a placeholder. The live value is real. Don't apply the repo file over the live config without fixing it first.
- **No Supabase operator.** The `supabase-operator` namespace does not exist. `node/REBUILD-PLAN.md` step 8 and 9 describe the operator path, which the live cluster does not use.
- **`ci` namespace does not exist.** Old docs that copy secrets from it are stale.
- **Gitea PVC:** the repo doesn't set a storage class. The live PVC uses `longhorn`. This is harmless but will show up in `kubectl diff`.

## Related docs

- `app/README.md` — how the app is deployed and what it needs.
- `app/PLAN.md` — the original app design document.
- `node/REBUILD-PLAN.md` — rebuilding the node from scratch.
- `node/BACKUPS.md` — the k3s datastore backup and restore procedure.
- `supabase/SECURITY-AUDIT.md` — findings for the Supabase stack.
