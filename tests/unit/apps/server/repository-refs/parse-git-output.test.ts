import { describe, expect, it } from "vite-plus/test";
import { gitFailed } from "#server/adapters/local-git/git-commands.ts";
import { checkoutFailure } from "#server/features/repository-refs/git/checkout-repository-ref.ts";
import {
  localBranchFromRecord,
  parseForEachRef,
  remoteBranchFromRecord,
  remoteDefaultBranchFromRecord,
  tagFromRecord,
} from "#server/features/repository-refs/git/parse-for-each-ref.ts";
import { fitRepositoryRefs } from "#server/features/repository-refs/git/read-repository-refs.ts";
import { parseWorktreeList } from "#server/repository/repository-access.ts";

const commit = "a".repeat(40);

describe("git ref parsing", () => {
  it("reads tracking, worktree, and upstream details from for-each-ref records", () => {
    const stdout = [
      record("refs/heads/main", "origin/main", "behind 2", "/repo"),
      record("refs/heads/feature", "origin/feature", "ahead 3, behind 1", ""),
      record("refs/heads/orphan", "origin/orphan", "gone", ""),
      record("refs/heads/local", "", "", "/repo/../worktrees/local"),
    ].join("\n");

    const branches = parseForEachRef(`${stdout}\n`).map(localBranchFromRecord);

    expect(branches).toEqual([
      {
        name: "main",
        target: commit,
        upstream: { ahead: 0, behind: 2, gone: false, name: "origin/main" },
        worktreePath: "/repo",
      },
      {
        name: "feature",
        target: commit,
        upstream: { ahead: 3, behind: 1, gone: false, name: "origin/feature" },
      },
      {
        name: "orphan",
        target: commit,
        upstream: { ahead: 0, behind: 0, gone: true, name: "origin/orphan" },
      },
      {
        name: "local",
        target: commit,
        worktreePath: "/repo/../worktrees/local",
      },
    ]);
  });

  it("splits remote branches on the remote name and skips symbolic refs", () => {
    const records = parseForEachRef(
      [
        record(
          "refs/remotes/origin/HEAD",
          "",
          "",
          "",
          "refs/remotes/origin/main",
        ),
        record("refs/remotes/origin/feature/REB-1/nested", "", "", ""),
        record("refs/remotes/upstream/main", "", "", ""),
      ].join("\n"),
    );

    expect(records.map(remoteBranchFromRecord)).toEqual([
      undefined,
      { name: "feature/REB-1/nested", remote: "origin", target: commit },
      { name: "main", remote: "upstream", target: commit },
    ]);
    expect(records.map(remoteDefaultBranchFromRecord)).toEqual([
      { name: "main", remote: "origin" },
      undefined,
      undefined,
    ]);
  });

  it("reads worktrees from the NUL separated porcelain listing", () => {
    const stdout = [
      "worktree /repo",
      `HEAD ${commit}`,
      "branch refs/heads/main",
      "",
      "worktree /repo/.worktrees/spike",
      `HEAD ${commit}`,
      "detached",
      "",
      "worktree /media/usb/fix",
      `HEAD ${commit}`,
      "branch refs/heads/fix",
      "locked on the external drive",
      "prunable gitdir file points to non-existent location",
      "",
      "worktree /bare.git",
      "bare",
      "",
    ].join("\0");

    expect(parseWorktreeList(stdout)).toEqual([
      { head: { branch: "main", commit }, main: true, path: "/repo" },
      { head: { commit }, main: false, path: "/repo/.worktrees/spike" },
      {
        head: { branch: "fix", commit },
        main: false,
        path: "/media/usb/fix",
        locked: "on the external drive",
        missing: true,
      },
    ]);
  });

  it("uses commit targets for tags and keeps an annotated tag's own object", () => {
    const peeledCommit = "b".repeat(40);
    const records = parseForEachRef(
      [
        record("refs/tags/lightweight", "", "", ""),
        record(
          "refs/tags/annotated",
          "",
          "",
          "",
          "",
          "tag",
          peeledCommit,
          "commit",
        ),
        record("refs/tags/tree", "", "", "", "", "tag", "c".repeat(40), "tree"),
      ].join("\n"),
    );

    expect(records.map(tagFromRecord)).toEqual([
      { name: "lightweight", target: commit },
      { name: "annotated", target: peeledCommit, object: commit },
      undefined,
    ]);
  });

  it("maps git checkout errors to typed failures", () => {
    expect(
      checkoutFailure(
        rejectedByGit(
          "fatal: 'feature' is already checked out at '/repo/.worktrees/feature'",
        ),
        "feature",
      ),
    ).toEqual({
      _tag: "BranchCheckedOutElsewhere",
      name: "feature",
      worktreePath: "/repo/.worktrees/feature",
    });
    expect(
      checkoutFailure(
        rejectedByGit(
          "error: pathspec 'missing' did not match any file(s) known to git",
        ),
        "missing",
      ),
    ).toEqual({ _tag: "RefMissing", name: "missing" });
    for (const message of [
      "error: Your local changes to the following files would be overwritten by checkout:\n\tREADME.md",
      "error: Updating the following directories would lose untracked files in them:\n\tdir",
    ]) {
      expect(checkoutFailure(rejectedByGit(message), "main")).toMatchObject({
        _tag: "CheckoutRejected",
        reason: "LocalChanges",
      });
    }
  });

  it("enforces the ref collection limits", () => {
    const fitted = fitRepositoryRefs({
      branches: Array.from({ length: 5 }, (_, index) => ({
        name: `branch-${index}`,
      })),
      remoteBranches: Array.from({ length: 30_000 }, (_, index) => ({
        name: `feature/${index}-${"x".repeat(40)}`,
        remote: "origin",
      })),
      repositoryId: "00000000-0000-4000-8000-000000000001",
      tags: [{ name: "v1.0.0" }],
      truncated: { branches: false, remoteBranches: false, tags: false },
      worktrees: [
        { head: { branch: "main", commit }, main: true, path: "/repo" },
      ],
    });

    expect(fitted.branches).toHaveLength(5);
    expect(fitted.remoteBranches).toHaveLength(20_000);
    expect(fitted.tags).toEqual([{ name: "v1.0.0" }]);
    expect(fitted.truncated).toMatchObject({
      branches: false,
      remoteBranches: true,
    });
  });
});

function record(
  name: string,
  upstream: string,
  track: string,
  worktreePath: string,
  symref = "",
  objectType = "commit",
  peeledObject = "",
  peeledObjectType = "",
) {
  return [
    name,
    commit,
    objectType,
    peeledObject,
    peeledObjectType,
    upstream,
    track,
    worktreePath,
    symref,
  ].join("\0");
}

function rejectedByGit(detail: string) {
  return { ...gitFailed("Failed", detail), exitCode: 128 };
}
