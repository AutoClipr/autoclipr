# AutoClipr — project context for Claude

AI video clipping SaaS: turns long-form videos into short clips with subtitles, exports, and credit-based subscriptions. Monorepo; see `README.md` for the full setup.

## Layout

- `apps/web` — Next.js 15 (App Router) + ShadCN UI. Deploys to Vercel.
- `apps/api` — NestJS REST API (Clean Architecture). Deploys to Railway.
- `apps/workers` — NestJS + BullMQ background processors. Deploys to Railway.
- `apps/emails` — email templates.
- `packages/monitoring` — shared monitoring code.
- `supabase/` — SQL migrations (run in order in the Supabase SQL editor) and Supabase config.
- `k8s/` — Kubernetes manifests for the dev cluster (see below).
- `observability/`, `scripts/` (Redis helpers for Windows, PowerShell), `docker-compose*.yml`.
- `task.md` — local run checklist and current setup state.
- `DEPLOY.md`, `RAILWAY.md` — deployment guides.

## Commands

- `npm run dev:web` / `dev:api` / `dev:worker` from the root, or `make dev-web` / `dev-api` / `dev-worker`.
- `npm run build:api` / `build:web`.
- `make docker-up` — `docker compose up --build`.
- API health check: `http://localhost:8080/health`. Web dev server: port 3000.
- Node.js 20+ required.

## Environment and secrets

- Local env lives in a root `.env` (gitignored). `apps/api` and `apps/workers` read `../../.env`. `apps/web/.env` holds only `NEXT_PUBLIC_*` values.
- `.env.example` documents the variables. Never commit a real `.env`.
- Production secrets go in the Vercel and Railway dashboards, not in files.
- **Never write real keys, passwords, or tokens into `DEPLOY.md`, `RAILWAY.md`, `README.md`, or any other tracked file.** Those are pushed to GitHub.
- `.info` (gitignored) holds local infrastructure endpoints and credentials, including RustFS. Read it when a value is needed; don't copy its contents into tracked files.

## Kubernetes (dev cluster)

- Use kubeconfig `~/.kube/k3s-vps.yaml` for all `kubectl` commands: `export KUBECONFIG=~/.kube/k3s-vps.yaml`. The default kubeconfig does not point at this cluster.
- Namespaces come from the manifests: `rustfs` (`k8s/platform/rustfs.yaml`), `redis` (`k8s/platform/redis.yaml`), and `autoclipr` (the app, `k8s/app/`). `k8s/README.md` indexes the layout.
- Secret `rustfs-credentials` (namespace `rustfs`) holds `RUSTFS_ACCESS_KEY` and `RUSTFS_SECRET_KEY`. It was created by hand with `kubectl create secret`, not from a file. Don't recreate it without checking whether it already exists.
- App secrets are templated in `k8s/secrets/`. Copy each `*.example.yaml`, fill in the placeholders, and keep the filled copy out of git. `k8s/app/secret.yaml` and `k8s/secrets/autoclipr-*-env.yaml` are git-ignored.
- `k8s/app/PLAN.md` still refers to RustFS at `rustfs.autoclipr.svc`. The live RustFS lives in namespace `rustfs`, so update that reference before wiring the app to RustFS.
- `k8s/platform/redis.yaml` and `k8s/platform/rustfs.yaml` run in their own namespaces, not `autoclipr`. Both are applied to the cluster.

## Git

- Main branch: `main`. Commit messages use conventional prefixes (`feat:`, `fix:`, `chore:`).
- Follow the global rules: no `Co-Authored-By` trailers in commits.
