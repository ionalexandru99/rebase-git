import { repositoryRejected } from "#contracts/git/git-failures.contract.ts";
import type { RepositoryWorktree } from "#contracts/repository-refs/repository-refs.contract.ts";
import type { WorktreeChanged } from "#contracts/repository-worktrees/repository-worktrees.contract.ts";
import {
  type GitCommandRunner,
  runRepositoryGit,
} from "#server/adapters/local-git/git-commands.ts";
import { changeIo } from "#server/features/repository-changes/git/change-failures.ts";
import {
  mapConcurrently,
  worktreeIdentities,
} from "#server/features/repository-changes/git/change-files.ts";
import { conflicted } from "#server/features/repository-changes/git/read-changes.ts";
import {
  contentIdentity,
  fingerprint,
} from "#server/repository/comparison/fingerprint.ts";
import { parseWorktreeStatus } from "#server/repository/repository-operation.ts";

export async function countChanges(
  git: GitCommandRunner,
  directory: string,
  includeIgnored = false,
) {
  const output = await runRepositoryGit(git, directory, [
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
    "--untracked-files=normal",
    ...(includeIgnored ? ["--ignored=matching"] : []),
  ]);
  const codes = output
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.slice(0, 2));
  return {
    unstaged: codes.filter((xy) => xy[1] !== " ").length,
    staged: codes.filter(
      (xy) => xy[0] !== " " && xy[0] !== "?" && !conflicted(xy),
    ).length,
  };
}

export async function confirmRemoval(
  git: GitCommandRunner,
  worktree: RepositoryWorktree,
  confirmation: string | undefined,
) {
  const { path, head } = worktree;
  if (worktree.missing) {
    if (confirmation === undefined)
      throw repositoryRejected("GitFailed", "The worktree folder is missing.");
    return { force: false };
  }
  if (confirmation === "automatic") {
    const { unstaged, staged } = await countChanges(git, path, true);
    if (unstaged + staged > 0)
      throw repositoryRejected("Busy", "The worktree has local changes.");
    return { force: false };
  }
  const status = await runRepositoryGit(git, path, [
    "status",
    "--porcelain=v2",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignored=traditional",
    "--ignore-submodules=none",
  ]);
  const paths = new Set(
    parseWorktreeStatus(status).status.map((entry) => entry.slice(3)),
  );
  const ignored: string[] = [];
  for (const entry of status.split("\0")) {
    if (
      ((entry.startsWith("? ") || entry.startsWith("! ")) &&
        entry.endsWith("/")) ||
      /^[1u] .. S.(?:M|.U)/.test(entry)
    )
      throw repositoryRejected(
        "GitFailed",
        "Move or save changes in the nested repository first.",
      );
    if (entry.startsWith("? ")) paths.add(entry.slice(2));
    if (entry.startsWith("! ")) ignored.push(entry.slice(2));
  }
  const files = [...paths];
  const ignoredFiles = await worktreeIdentities(path, ignored);
  const contents = await changeIo(() =>
    mapConcurrently(files, (file) => contentIdentity(path, file)),
  );
  const current = fingerprint(
    path,
    head.branch ?? "",
    head.commit,
    status,
    contents.join("\0"),
    ignoredFiles.join("\0"),
  );
  if (confirmation !== current)
    throw {
      _tag: "WorktreeChanged",
      paths: files.slice(0, 3),
      count: files.length,
      fingerprint: current,
    } satisfies WorktreeChanged;
  return { force: files.length > 0 };
}
