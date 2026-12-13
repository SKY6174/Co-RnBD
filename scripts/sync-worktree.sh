#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

root=$(git rev-parse --show-toplevel)
cd "$root"
[ -f .git ] || fail "Run this command in the existing linked Co-RnBD worktree."
origin=$(git config --get remote.origin.url | tr '[:upper:]' '[:lower:]')
case "$origin" in
  https://github.com/sky6174/co-rnbd|https://github.com/sky6174/co-rnbd.git|git@github.com:sky6174/co-rnbd|git@github.com:sky6174/co-rnbd.git) ;;
  *) fail "Expected origin to be SKY6174/Co-RnBD." ;;
esac

for operation in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_START rebase-apply rebase-merge sequencer; do
  [ ! -e "$(git rev-parse --git-path "$operation")" ] || fail "Finish the active Git operation before syncing."
done
status=$(git status --porcelain --untracked-files=all)
[ -z "$status" ] || fail "Save tracked changes and untracked files before syncing."
previous=$(git rev-parse --verify HEAD)
branch=$(git branch --show-current)
git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
target=$(git rev-parse --verify refs/remotes/origin/main)

if ! git merge-base --is-ancestor "$previous" "$target"; then
  [ -n "$branch" ] || fail "The detached commit is outside origin/main."
  review=$(gh pr view "$branch" --repo SKY6174/Co-RnBD --json state,baseRefName,headRefOid,mergeCommit \
    --jq 'select(.state == "MERGED" and .baseRefName == "main" and .mergeCommit) | [.headRefOid, .mergeCommit.oid] | join(" ")') ||
    fail "Could not verify the GitHub pull request for this branch."
  read -r reviewed_head merge_commit <<EOF
$review
EOF
  [ "$reviewed_head" = "$previous" ] && [ -n "$merge_commit" ] &&
    git merge-base --is-ancestor "$merge_commit" "$target" ||
    fail "The current commit is not the merged PR head for origin/main."
fi

if [ "$previous" != "$target" ] || [ -n "$branch" ]; then
  git switch --detach --no-overwrite-ignore "$target"
fi
printf 'Worktree: %s\nMerged main: %s\n' "$root" "$target"
