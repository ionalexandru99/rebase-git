import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  type HeadMoved,
  type ReadRepositoryReflog,
  type ReflogRef,
  RepositoryReflogApi,
  type ResetDiscardsChanges,
  type ResetToCommit,
} from "#contracts/repository-reflog/repository-reflog.contract.ts";
import type { RefMissing } from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  type EnvironmentFeature,
  type RepositoryDependencies,
  repositoryRoutes,
} from "#server/adapters/environment-transport/environment-routes.ts";
import {
  type GitCommandRunner,
  isGitFailed,
  runRepositoryGit,
} from "#server/adapters/local-git/git-commands.ts";
import { isMissingPath } from "#server/error-inspection.ts";
import { changeIo } from "#server/features/repository-changes/git/change-failures.ts";
import { mapConcurrently } from "#server/features/repository-changes/git/change-files.ts";
import {
  groupReflog,
  parseReflog,
} from "#server/features/repository-reflog/reflog-entries.ts";
import { readRefTarget } from "#server/features/repository-refs/git/ref-git.ts";
import { fingerprint } from "#server/repository/comparison/fingerprint.ts";
import {
  atRebaseEditStop,
  type RepositoryWritePolicy,
} from "#server/repository/repository-coordination.ts";
import { parseWorktreeStatus } from "#server/repository/repository-operation.ts";

const maximumEntries = 2_000;
const listedDiscards = 20;
const lineFormat = "%H%x1f%gd%x1f%gs%x1f%s";

const resetPolicy: RepositoryWritePolicy = {
  name: "reset",
  locks: { refs: "wait", worktree: "wait" },
  duringOperation: atRebaseEditStop,
};

export function repositoryReflogFeature(
  dependencies: RepositoryDependencies,
): EnvironmentFeature {
  const { command, query } = repositoryRoutes(dependencies);
  return {
    routes: [
      query(RepositoryReflogApi.read, (input, git) => readReflog(git, input)),
      command(RepositoryReflogApi.reset, resetPolicy, (input, git) =>
        resetToCommit(git, input),
      ),
    ],
  };
}

async function readReflog(
  git: GitCommandRunner,
  { worktreePath, ref }: ReadRepositoryReflog,
) {
  const [output, tips] = await Promise.all([
    readReflogOutput(git, worktreePath, ref),
    runRepositoryGit(
      git,
      worktreePath,
      [
        "for-each-ref",
        "--format=%(objectname)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ],
      { maxOutputBytes: 16 * 1_048_576 },
    ),
  ]);
  const lines = parseReflog(output);
  const kept = lines.slice(0, maximumEntries);
  const orphaned = await readOrphaned(
    git,
    worktreePath,
    [...new Set(kept.map((line) => line.oid))],
    tips.split("\n").filter((tip) => tip.length > 0),
  );
  return {
    entries: groupReflog(lines, orphaned, maximumEntries),
    truncated: lines.length > maximumEntries,
  };
}

async function readReflogOutput(
  git: GitCommandRunner,
  directory: string,
  ref: ReflogRef,
) {
  try {
    return await runRepositoryGit(
      git,
      directory,
      [
        "reflog",
        "show",
        "--no-abbrev",
        "--date=unix",
        `--max-count=${maximumEntries + 1}`,
        `--format=${lineFormat}`,
        ref._tag === "Head" ? "HEAD" : `refs/heads/${ref.name}`,
      ],
      { maxOutputBytes: 8 * 1_048_576 },
    );
  } catch (error) {
    if (
      isGitFailed(error) &&
      /does not have any commits yet/i.test(error.detail)
    )
      return "";
    throw error;
  }
}

async function readOrphaned(
  git: GitCommandRunner,
  directory: string,
  oids: readonly string[],
  tips: readonly string[],
) {
  if (oids.length === 0) return new Set<string>();
  const output = await runRepositoryGit(
    git,
    directory,
    ["rev-list", "--stdin"],
    {
      input: `${[...oids, ...tips.map((tip) => `^${tip}`)].join("\n")}\n`,
      maxOutputBytes: 64 * 1_048_576,
    },
  );
  const candidates = new Set(oids);
  return new Set(
    output
      .split("\n")
      .map((oid) => oid.trim())
      .filter((oid) => candidates.has(oid)),
  );
}

async function resetToCommit(git: GitCommandRunner, command: ResetToCommit) {
  const { worktreePath, target, mode, expectedHead, discard } = command;
  const head = await readRefTarget(git, worktreePath, "HEAD");
  if (head !== expectedHead)
    throw { _tag: "HeadMoved", head: head ?? null } satisfies HeadMoved;
  const commit = await readRefTarget(git, worktreePath, `${target}^{commit}`);
  if (commit === undefined)
    throw { _tag: "RefMissing", name: target } satisfies RefMissing;
  if (mode === "hard")
    await requireDiscardConfirmed(git, worktreePath, commit, discard);
  await runRepositoryGit(
    git,
    worktreePath,
    ["reset", `--${mode}`, "--quiet", commit],
    { timeoutMilliseconds: 120_000 },
  );
  return { head: commit };
}

async function requireDiscardConfirmed(
  git: GitCommandRunner,
  directory: string,
  target: string,
  discard: string | undefined,
) {
  const read = (args: string[]) =>
    runRepositoryGit(git, directory, args, {
      globalArguments: ["--no-optional-locks"],
      maxOutputBytes: 64 * 1_048_576,
    });
  const [status, diff] = await Promise.all([
    read([
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=no",
      "--no-renames",
    ]),
    read([
      "diff",
      "-R",
      "--raw",
      "-z",
      "--no-renames",
      "--ignore-submodules=none",
      "--diff-filter=ADT",
      target,
      "--",
    ]),
  ]);
  const edited = new Set(
    parseWorktreeStatus(status).status.map((record) => record.slice(3)),
  );
  const writes: { path: string; mode: string }[] = [];
  const tracked = new Set<string>();
  const fields = diff.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [before, after] = fields[i]?.slice(1).split(" ") ?? [];
    const path = fields[i + 1];
    if (!path || !after) continue;
    if (before !== "000000") tracked.add(path);
    if (after !== "000000") writes.push({ path, mode: after });
  }
  const blockers = await changeIo(() =>
    mapConcurrently(writes, ({ path, mode }) =>
      blockingPaths(directory, path, mode),
    ),
  );
  for (const files of blockers)
    for (const file of files) if (!tracked.has(file)) edited.add(file);
  const paths = [...edited].sort();
  if (paths.length === 0) return;
  const contents = await changeIo(() =>
    mapConcurrently(paths, (path) => contentIdentity(directory, path)),
  );
  const confirmed = fingerprint(
    target,
    status,
    paths.join("\0"),
    contents.join("\0"),
  );
  if (discard === confirmed) return;
  throw {
    _tag: "ResetDiscardsChanges",
    paths: paths.slice(0, listedDiscards),
    count: paths.length,
    fingerprint: confirmed,
  } satisfies ResetDiscardsChanges;
}

async function blockingPaths(directory: string, path: string, mode: string) {
  const entry = await worktreeEntry(directory, path);
  if (!entry) return [];
  if (!entry.info.isDirectory()) return [entry.path];
  if (mode === "160000") return [];
  const entries = await readdir(join(directory, path), {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((child) => !child.isDirectory())
    .map((child) =>
      relative(directory, join(child.parentPath, child.name)).replaceAll(
        sep,
        "/",
      ),
    );
}

async function worktreeEntry(directory: string, path: string) {
  let current = "";
  for (const part of path.split("/")) {
    current = current ? `${current}/${part}` : part;
    const info = await lstat(join(directory, current)).catch((error) => {
      if (isMissingPath(error)) return null;
      throw error;
    });
    if (!info) return;
    if (!info.isDirectory() || current === path) return { path: current, info };
  }
}

async function contentIdentity(directory: string, path: string) {
  const entry = await worktreeEntry(directory, path);
  if (entry?.path !== path) return "missing";
  const file = join(directory, path);
  const hash = createHash("sha256");
  if (entry.info.isSymbolicLink())
    hash.update(await readlink(file, { encoding: "buffer" }));
  else if (entry.info.isFile())
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  return `${entry.info.mode}:${hash.digest("hex")}`;
}
