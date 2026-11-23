# AutoClipr production cluster

When asked to access or perform any operation in the AutoClipr production cluster, use this kubeconfig:

- Path: `.kube/autoclipr-prod.yaml` (relative to the repo root; gitignored via `.kube/`)
- Usage: `KUBECONFIG=.kube/autoclipr-prod.yaml kubectl ...`, or `export KUBECONFIG=<absolute path>` for the session.

Do not use `~/.kube/k3s-vps.yaml` or the default kubeconfig for production work.

Never print the contents of the kubeconfig file, and never copy its credentials into tracked files.
