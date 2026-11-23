---
name: git-branch-commit-push
description: Create or check out a branch, commit the pending changes with a conventional message, and push to origin for AutoClipr. Use when the user asks to branch, commit, push, or ship changes in this repo.
---

# Branch, commit, and push (AutoClipr)

Use this for any "create a branch", "commit this", "push", or "ship this" request in `/Users/aryanmaurya/code/autoclipr`.

## Rules

- Remote is `origin`. Base branch for new work is the remote default: `main` if `origin` has it, otherwise `master`. Detect it in the Branch step; do not assume. Branch names are `<type>/<short-kebab-desc>`, where `<type>` is one of `feat`, `fix`, `chore`, `docs`, `refactor`, `test`. Example: `chore/k8s-registry-mirror`.
- Commit messages use conventional prefixes (`feat:`, `fix:`, `chore:`, `docs:`, ...). Use a scope when it helps, e.g. `fix(k8s): ...`.
- **Never** add a `Co-Authored-By:` trailer or any other co-author line to a commit. This overrides the default attribution line.
- Never commit secrets or local config: `.env*`, `.info`, `CLAUDE.local.md`, `k8s/app/secret.yaml`, `k8s/rustfs-credentials.yaml`, `.gitea`. If one shows up in `git status`, stop and tell the user. Do not commit it.
- Never print secret values. Check the diff for keys, tokens, and passwords before committing.
- Stage files by explicit path. Do not use `git add -A` or `git add .`.
- Do not push to `main` or `master` directly unless the user explicitly asks. If the current branch is the base branch and the user asked for a commit, create a branch first.
- Do not force-push. If the push is rejected, report it and ask how to proceed.

## Steps

1. **Inspect state.** Run `git status --short`, `git branch --show-current`, and `git diff --stat`. Decide whether the changes belong in one commit or several logical commits.
2. **Branch.**
   - Detect the base branch: `if git ls-remote --exit-code --heads origin main >/dev/null 2>&1; then BASE=main; else BASE=master; fi`. Run `git fetch origin "$BASE"` first so it is not stale.
   - If the user named a branch, use it. If it already exists locally, check it out (`git checkout <name>`). Otherwise create it from `$BASE`: `git checkout -b <name> "origin/$BASE"`.
   - If the user did not name a branch and the current branch is `$BASE`, derive a name from the change using the `<type>/<desc>` rule. Tell the user the name you chose.
   - If the current branch is already a feature branch and the user did not ask for a new one, stay on it.
3. **Review.** Read the diff of every file to be committed. Check it for secrets (see Rules).
4. **Commit.** Stage the explicit paths with `git add <path>...`. Write the message to a heredoc and commit with `git commit -F -`. The message has a conventional subject line and an optional body. No trailers.
5. **Push.** Run `git push -u origin <branch>`. If the branch already tracks `origin`, `git push` is enough.
6. **Report.** Give the user the branch name, the commit hashes and subjects, and the push result. If the push failed, include the exact error.

## Example

```bash
cd /Users/aryanmaurya/code/autoclipr
git status --short
BASE=master  # or main, if origin has it (see Branch step)
git fetch origin "$BASE"
git checkout -b chore/k8s-registry-mirror "origin/$BASE"
git add k8s/node/registries.yaml k8s/node/README.md
git commit -q -F - <<'MSG'
chore(node): mirror registry through ClusterIP

Point the k3s node mirror at the registry Service ClusterIP.
MSG
git push -u origin chore/k8s-registry-mirror
```
