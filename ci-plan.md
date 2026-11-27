# CI/CD plan — AutoClipr self-hosted Gitea

Checklist for moving the current manual image builds to an automated pipeline with
three on-demand redeploy buttons. Complete the items in order; each unchecked box is
still to do.

## Current state

- Gitea 1.24 runs in namespace `gitea` (`k8s/platform/gitea.yaml`), exposed at
  `https://git.autoclipr.com`, with SQLite on a PVC. Actions are enabled
  (`GITEA__actions__ENABLED=true`, see step 1).
- A single in-cluster `act_runner` (`gitea/act_runner:latest`) is registered to
  `Autoclipr/autoclipr` and online with labels `self-hosted, k3s, kaniko`.
- Registry is a plain Docker distribution Service in namespace `registry`
  (Service ClusterIP `10.43.182.184:5000`), ClusterIP only, no auth. The canonical
  image prefix is now `registry.registry.svc.cluster.local:5000`; the node's
  containerd maps that name (and legacy `localhost:5000`) to the Service IP.
- Kaniko build manifests live in `k8s/app/build/` (`api.yaml`, `web.yaml`,
  `workers.yaml`, `namespace.yaml`) and push `:master` plus an immutable short-SHA
  tag. They clone `git.autoclipr.com` using the `gitea-clone-token` Secret in
  `autoclipr-build`.
- Deployments `api`, `web`, `workers` are in namespace `autoclipr` with
  `imagePullPolicy: Always` and all three use `RollingUpdate` (`workers` was
  changed from `Recreate` in step 7).
- Registry growth is bounded by a `registry-retention` CronJob (namespace
  `registry`, every 6 hours): it keeps `master` + the two newest SHA tags per
  repository (3 tags total), then garbage-collects orphaned blobs. See
  `k8s/platform/registry-retention.yaml` and step 7.
- Use kubeconfig `.kube/autoclipr-prod.yaml` (gitignored, identical to
  `~/.kube/k3s-vps.yaml`) for all `kubectl` commands.

## Target flow

```
push to master
  -> Gitea Actions workflow (build.yml)
  -> kubectl creates a kaniko Job in autoclipr-build and waits for it
  -> image pushed to registry with an immutable SHA tag and the :master tag

click "Run workflow" (one button per service)
  -> kubectl patches the deployment image in autoclipr
  -> kubectl rollout status waits until the new pod is healthy
```

Why this design: Gitea Actions is native to Gitea 1.24 and gives us the manual
"Run workflow" button for free; reusing the existing kaniko Jobs avoids privileged
Docker-in-Docker on the runner; serialized builds avoid the single node's memory
limit (three concurrent kaniko builds already caused a Pending workers pod).

---

## 1. Enable Gitea Actions

- [x] Add `GITEA__actions__ENABLED=true` to the Gitea container `env` in `k8s/platform/gitea.yaml`.
- [x] Apply the manifest: `KUBECONFIG=.kube/autoclipr-prod.yaml kubectl apply -f k8s/platform/gitea.yaml`.
  - Applied with `-l app=gitea` to avoid a pre-existing PVC drift (`storageClassName: longhorn` exists live but is missing from the manifest).
- [x] Confirm the Gitea pod restarts and is Ready; verify the **Actions** tab appears in the web UI.
  - Pod `gitea-69d86b695b-fnfdk` is Running 1/1; logs show Actions storage initialised at `/data/gitea/actions_log` and `/data/gitea/actions_artifacts`.

## 2. Prepare the runner registration

- [x] In Gitea: **Site Administration -> Actions -> Runners**, create a registration token. Store it in a password manager, never in a tracked file.
  - Done via the repo API (`POST /api/v1/repos/Autoclipr/autoclipr/actions/runners/registration-token`) using the existing Gitea account; token was passed via stdin and never printed or written to a tracked file.
- [x] Generate the runner config once with `act_runner generate-config > config.yaml`.
  - Generated with `gitea/act_runner:latest` in a throwaway pod; labels set to `self-hosted:host`, `k3s:host`, `kaniko:host`, cache disabled, `runner.file` set to `/data/.runner`.
- [x] Store the registration token as a Kubernetes Secret in `gitea` (key `token` in `act-runner-registration`). Registration itself happens when the runner Deployment starts in step 3.
- [x] Create a Kubernetes Secret in `gitea` holding the config file as key `config.yaml` (`act-runner-config`). Temporary pods and local temp files were deleted.

## 3. Deploy the act_runner

- [x] Add `k8s/platform/act-runner.yaml`: a Deployment using `gitea/act_runner:latest` (per instruction to use latest tags; runner releases are `0.x`, not `1.x`), ServiceAccount `ci-runner`, config mounted read-only at `/config.yaml`, started via the image entrypoint with `CONFIG_FILE=/config.yaml`.
  - Added a 1Gi PVC `act-runner-data` mounted at `/data` so `/data/.runner` survives restarts.
  - Registration token was used once at startup; after confirming registration, the token env var and `act-runner-registration` Secret were removed.
- [x] Apply it with the kubeconfig above and confirm the pod is Running.
- [x] Confirm the runner shows as **online** in Gitea's runner list with labels `self-hosted, k3s, kaniko` (`autoclipr-k3s-runner`).

## 4. Least-privilege RBAC for the runner

- [x] Create ServiceAccount `ci-runner` in namespace `gitea`. (Created in step 3 as part of `act-runner.yaml`.)
- [x] In `autoclipr-build`, create a Role granting: `jobs` (create, get, list, watch, patch, delete), `jobs/status` (get), `pods` (get, list, watch), `pods/log` (get). Bind it to `ci-runner` from namespace `gitea`.
- [x] In `autoclipr`, create a Role granting: `deployments` (get, list, watch, patch), `replicasets` (get, list, watch), `pods` (get, list, watch). Bind it to `ci-runner` from namespace `gitea`.
  - Both Roles/RoleBindings live in `k8s/platform/ci-rbac.yaml`.
- [x] Verify with `kubectl auth can-i` as the ServiceAccount: `create jobs -n autoclipr-build` = yes, `patch deployments -n autoclipr` = yes, `create/delete deployments -n autoclipr` = no, `create jobs -n default` = no.
- [x] Do **not** mount a kubeconfig or cluster-admin token into the runner. Only the `ci-runner` ServiceAccount token is mounted.

## 5. Automated build workflow

- [x] Create `.gitea/workflows/build.yml` triggered by `push` to `master` (plus `workflow_dispatch` for manual tests).
  - The pinned runner does not support `builtin:checkout`, so the workflow clones the repo with `GITHUB_TOKEN` via `git`; no Node.js needed.
  - `kubectl` is downloaded at runtime to `/data/bin/kubectl` (the runner image does not include it).
- [x] Set `concurrency: group: image-builds, cancel-in-progress: false` so builds never overlap on the single node.
- [x] Use a matrix over `api`, `web`, `workers` with `max-parallel: 1`.
- [x] Render each manifest from `k8s/app/build/<service>.yaml` with a unique job name including the short SHA, `kubectl apply` it, then wait for completion.
  - Hardened in step 7: `kubectl wait --for=condition=complete` blocks for the full timeout when a Job fails, so the workflow now polls `status.succeeded`/`status.failed`, fails fast, and retries once for transient build errors.
- [x] Extend the kaniko args to push both `:<short-sha>` (immutable) and `:master`; keep the deployment on `:master`.
- [x] Stream `kubectl logs job/<name>` into the workflow log, then delete the completed Job.
- [x] Mark the workflow as failed if any build Job fails (`set -eu` in each step).
- [x] Test: push a commit and verify the run succeeds, the digest in the registry changes, and no Job is left behind.
  - Verified with commit `f397153`: all three matrix jobs succeeded sequentially; registry has tags `master` and `f397153` for `api`, `web`, and `workers`; no Jobs remain in `autoclipr-build`.

The authoritative version is `.gitea/workflows/build.yml`. Shape of the
serialized matrix and the fail-fast Job wait:

```yaml
concurrency:
  group: image-builds
  cancel-in-progress: false
jobs:
  build:
    runs-on: [self-hosted, k3s]
    strategy:
      max-parallel: 1
      matrix:
        service: [api, web, workers]
    steps:
      # Checkout uses git + GITHUB_TOKEN; kubectl is downloaded to /data/bin.
      - name: Build ${{ matrix.service }}
        run: |
          SHORT=$(printf '%s' "$GITHUB_SHA" | cut -c1-7)
          NAME="build-${{ matrix.service }}-${SHORT}"
          # Render a unique Job name and IMAGE_SHA from the manifest, then apply.
          "$KUBECTL" apply -f "/tmp/${NAME}.rendered.yaml"
          # Poll status.succeeded / status.failed instead of kubectl wait.
          succeeded=$("$KUBECTL" -n autoclipr-build get job "$NAME" \
            -o jsonpath='{.status.succeeded}')
          failed=$("$KUBECTL" -n autoclipr-build get job "$NAME" \
            -o jsonpath='{.status.failed}')
          "$KUBECTL" -n autoclipr-build logs "job/$NAME"
          "$KUBECTL" -n autoclipr-build delete "job/$NAME" --ignore-not-found
```

## 6. Three manual redeploy buttons

Each of these gives a separate **Actions -> <name> -> Run workflow** button in Gitea. They do not auto-run on push.

- [x] Create `.gitea/workflows/redeploy-api.yml` with `on: workflow_dispatch` and an `image_tag` input defaulting to `master`.
- [x] Create `.gitea/workflows/redeploy-web.yml` with the same trigger/input.
- [x] Create `.gitea/workflows/redeploy-workers.yml` with the same trigger/input.
- [x] Each workflow patches the deployment image to `registry.registry.svc.cluster.local:5000/autoclipr/<service>:${IMAGE_TAG}`, then runs `kubectl -n autoclipr rollout status deployment/<service> --timeout=300s`.
  - Also patches `spec.template.metadata.annotations[autoclipr.com/redeploy-at]` with a UTC timestamp: patching only `:master` reports "(no change)" and never pulls the newly pushed digest.
- [x] Verify all three workflows appear with a Run workflow button and that a dispatch succeeds.
  - All three are active in Gitea; the workflow-specific Actions pages show "Run Workflow". Dispatches with `image_tag=96bf8c4` succeeded (runs 98-100), recreated all three pods, and their image IDs matched the registry digests for that tag.
- [x] Verify rollback: dispatch a run using an older SHA tag and confirm the deployment picks it up.
  - Run 101 deployed `api:f397153`; the new pod ran `sha256:2cc596f9...` (the older tag's digest). Run 102 restored `api:master` to `sha256:1292f53b...`.

Reference step for one service (repeat with the service name changed). The
redeploy-at annotation is essential — without it, re-applying the same `:master`
image is a no-op and no new pod is created:

```sh
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
kubectl -n autoclipr patch deployment api \
  -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"autoclipr.com/redeploy-at\":\"${STAMP}\"}},\"spec\":{\"containers\":[{\"name\":\"api\",\"image\":\"registry.registry.svc.cluster.local:5000/autoclipr/api:${IMAGE_TAG}\"}]}}}}"
kubectl -n autoclipr rollout status deployment/api --timeout=300s
```

## 7. Cleanups and hardening

- [x] Standardize the registry hostname: use `registry.registry.svc.cluster.local:5000` in both build manifests and deployments.
  - Added the mirror to `k8s/node/registries.yaml` and wrote the matching containerd `hosts.toml` on the node; a canary pod pulled an image by the FQDN before any manifest was changed.
  - Changed `IMAGE_REGISTRY` in all three build Jobs and the image fields in all three Deployments plus the three redeploy workflows. Also moved kaniko to `gcr.io/kaniko-project/executor:latest` per the "latest tags" instruction.
  - Verified: commit `84510b0` produced a successful build with kaniko `latest` pushing to the FQDN; all three tags were written. Redeploy runs 103-105 moved all three Deployments to the FQDN, and their pod image IDs matched the registry digests for `84510b0`.
- [x] Change `workers` from `Recreate` to `RollingUpdate` (`maxUnavailable: 0`, `maxSurge: 1`) to avoid a brief outage on redeploy.
  - Updated `k8s/app/workers.yaml` and patched the live Deployment; `kubectl` reports `RollingUpdate maxUnavailable=0 maxSurge=1`. Verified during the FQDN redeploy: the new pod was Ready before the old one was terminated.
- [x] Keep `gitea-clone-token`, `registry-pull`, and `web-build-env` only as Secrets in `autoclipr-build`; never put their values in workflow files or this repo.
  - All three exist in `autoclipr-build`. `registry-pull` also remains in `autoclipr` because kubelet needs it for `imagePullSecrets`, but it contains no credentials (empty `auths`). Verified the two `gitea-clone-token` copies had the same hash, then deleted the unused copy from `autoclipr` (no workload referenced it). Only `.env.example` files are tracked; real values live in gitignored Secrets/.env.
- [x] Add registry authentication before exposing the registry outside the cluster; update kaniko's `config.json` and deployment `imagePullSecrets` at the same time.
  - Not applicable yet: the Service is still `ClusterIP` only with no Ingress/NodePort, so there is no external exposure to authenticate. If it is exposed later, create htpasswd credentials, mount them in the registry, update `registry-pull` in both namespaces, and re-run the builds.
- [x] Avoid third-party GitHub Actions in workflows (e.g. `actions/checkout`); mirror them into Gitea or use shell steps with the provided token.
  - `git grep '^\\s*uses:' .gitea/workflows` finds nothing: all workflow steps are shell (`git clone` with `GITHUB_TOKEN`, `kubectl`, `wget`).

- [x] Keep at most 3 tags per image so the 10Gi registry PVC does not fill up.
  - Added `k8s/platform/registry-retention.yaml`: a `0 */6 * * *` CronJob (00:00, 06:00, 12:00, 18:00 UTC) in namespace `registry` that removes all but `master` and the two newest immutable SHA tags per repo (ordered by tag-directory mtime with `ls -1dt`, since BusyBox `find` has no `-printf`), then runs `/bin/registry garbage-collect /etc/docker/registry/config.yml --delete-untagged`. The manifest directories are the source of truth for tags, so deleting a tag directory untags it immediately; `REGISTRY_STORAGE_DELETE_ENABLED=true` already permits GC.
  - Verified: a one-off run cut each of `api`/`web`/`workers` from 11-12 tags to 3 (`master` + two SHAs) and PVC usage from 6.7G to 888M (9%). All 9 kept tags return HTTP 200 when requested with an OCI/Docker `Accept` header (plain `wget` gets a 404 with `err.message="OCI manifest found, but accept header does not support OCI manifests"` — not a missing image). GC takes ~4s and exited 0 on its first scheduled run. The 6-hour interval makes a push/GC collision very unlikely; the build workflow's single retry covers the rare case. Tags can temporarily exceed 3 between runs, so this trades a stricter bound for less frequent GC.

## 8. Acceptance criteria

- [x] A push to `master` produces three successful build runs and no leftover Jobs.
  - Verified repeatedly, most recently with commit `feeaa25` (run 109): all three matrix jobs succeeded and `kubectl get jobs -n autoclipr-build` returned no resources. Earlier confirmations: `f397153`, `903a3ea`, `84510b0`.
- [x] The running pod image IDs match the digests pushed by those builds.
  - Verified after the FQDN migration: redeploys of commit `84510b0` produced pod digests `sha256:3932320f…` (api), `sha256:15ea0bc7…` (web), `sha256:11e4608f…` (workers), each matching `Docker-Content-Digest` from the registry for that tag.
- [x] Each of the three redeploy buttons works independently and finishes with a healthy rollout.
  - Runs 98-100 (tag `96bf8c4`) and 103-105 (tag `master`) each recreated the target pod and ended with status 1. `workers` was observed doing a surge-before-terminate rollout after the `RollingUpdate` change.
- [x] A redeploy can be pointed at an older SHA tag to roll back.
  - Run 101 deployed `api:f397153` and the new pod ran the older digest `sha256:2cc596f9…`; run 102 restored `api:master` to `sha256:1292f53b…`.
- [x] Two quick pushes do not cause overlapping builds.
  - `concurrency: group: image-builds, cancel-in-progress: false` plus `max-parallel: 1`. Across successive commits (`903a3ea` → `84510b0` → `7a0cf43` → `feeaa25`) runs stayed serialized; run 109 began only after run 108 finished.
