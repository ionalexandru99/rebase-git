import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  type ReflogRef,
  RepositoryReflogApi,
  ResetDiscardsChanges,
  type ResetToCommit,
} from "#contracts/repository-reflog/repository-reflog.contract.ts";
import {
  createConflictedRebase,
  createRepository,
  fastImport,
  git,
} from "#tests-support/git.ts";
import { openTestEnvironment } from "#tests-support/server.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";

describe("repository reflog", () => {
  it("groups an amend and a rebase and marks the replaced tips as reflog-only", async () => {
    const path = await temporaryRepository();
    await git(path, "switch", "-c", "topic");
    await git(path, "commit", "--allow-empty", "-m", "topic");
    const amended = await git(path, "rev-parse", "HEAD");
    await git(path, "commit", "--amend", "--allow-empty", "-m", "topic again");
    const beforeRebase = await git(path, "rev-parse", "HEAD");
    await git(path, "switch", "main");
    await git(path, "commit", "--allow-empty", "-m", "on main");
    await git(path, "switch", "topic");
    await git(path, "rebase", "main");
    const reflog = await reflogClient(path);

    const [rebase, ...older] = (await reflog.read({ _tag: "Head" })).entries;
    const [branchRebase] = (
      await reflog.read({ _tag: "LocalBranch", name: "topic" })
    ).entries;

    expect(rebase).toMatchObject({
      action: "rebase",
      description: "Rebased onto main",
      previousOid: beforeRebase,
      oid: await git(path, "rev-parse", "HEAD"),
    });
    expect(older.find((entry) => entry.action === "amend")).toMatchObject({
      oid: beforeRebase,
      previousOid: amended,
      orphaned: true,
    });
    expect(older).toContainEqual(
      expect.objectContaining({
        action: "switch",
        description: "main → topic",
      }),
    );
    expect(branchRebase).toMatchObject({
      action: "rebase",
      previousOid: beforeRebase,
    });
  });

  it("applies soft, mixed and hard resets with their exact effects", async () => {
    const path = await temporaryRepository();
    const first = await commitFile(path, "one\n");
    const second = await commitFile(path, "two\n");
    await writeFile(join(path, "file.txt"), "local\n");
    await git(path, "add", "file.txt");
    const reflog = await reflogClient(path);

    await reflog.reset({ target: first, mode: "soft", expectedHead: second });
    expect(await state(path)).toEqual({
      head: first,
      staged: "file.txt",
      unstaged: "",
      content: "local\n",
    });

    await reflog.reset({ target: second, mode: "mixed", expectedHead: first });
    expect(await state(path)).toEqual({
      head: second,
      staged: "",
      unstaged: "file.txt",
      content: "local\n",
    });

    const discard = await discardWarning(
      reflog.reset({ target: first, mode: "hard", expectedHead: second }),
    );
    expect(discard).toMatchObject({
      _tag: "ResetDiscardsChanges",
      paths: ["file.txt"],
      count: 1,
    });
    expect(await state(path)).toMatchObject({ head: second });

    await reflog.reset({
      target: first,
      mode: "hard",
      expectedHead: second,
      discard: discard.fingerprint,
    });
    expect(await state(path)).toEqual({
      head: first,
      staged: "",
      unstaged: "",
      content: "one\n",
    });
  });

  it("requires fresh confirmation for ignored files and untracked paths blocking a hard reset", async () => {
    const path = await temporaryRepository();
    await fastImport(
      path,
      "commit refs/heads/target\ncommitter Rebase test <rebase@example.test> 0 +0000\ndata 6\ntarget\n" +
        "M 100644 inline cache/log\ndata 3\nnew\n" +
        "M 100644 inline folder/nested/file\ndata 3\nnew\n" +
        "M 100644 inline notes\ndata 3\nnew\n",
    );
    await writeFile(join(path, ".gitignore"), "cache/\n");
    await mkdir(join(path, "cache"));
    await writeFile(join(path, "cache/log"), "local");
    await writeFile(join(path, "cache/other"), "keep");
    await writeFile(join(path, "folder"), "mine");
    await mkdir(join(path, "notes"));
    await writeFile(join(path, "notes/draft.txt"), "draft");
    const reflog = await reflogClient(path);
    const target = await git(path, "rev-parse", "target");
    const expectedHead = await git(path, "rev-parse", "HEAD");
    const reset = (discard?: string) =>
      reflog.reset({ target, expectedHead, mode: "hard", discard });

    const first = await discardWarning(reset());
    expect(first).toMatchObject({
      _tag: "ResetDiscardsChanges",
      paths: ["cache/log", "folder", "notes/draft.txt"],
      count: 3,
    });
    await writeFile(join(path, "notes/draft.txt"), "final");
    const second = await discardWarning(reset(first.fingerprint));
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(await git(path, "rev-parse", "HEAD")).toBe(expectedHead);
    expect(await readFile(join(path, "notes/draft.txt"), "utf8")).toBe("final");

    await reset(second.fingerprint);
    expect(await readFile(join(path, "notes"), "utf8")).toBe("new");
    expect(await readFile(join(path, "cache/log"), "utf8")).toBe("new");
    expect(await readFile(join(path, "folder/nested/file"), "utf8")).toBe(
      "new",
    );
    expect(await readFile(join(path, "cache/other"), "utf8")).toBe("keep");
  });

  it("refuses a stale head and a reset during a rebase", async () => {
    const path = await temporaryRepository();
    const first = await commitFile(path, "one\n");
    const second = await commitFile(path, "two\n");
    const reflog = await reflogClient(path);

    await expect(
      reflog.reset({ target: first, mode: "soft", expectedHead: first }),
    ).rejects.toEqual({ _tag: "HeadMoved", head: second });

    const rebasing = await createConflictedRebase(await temporaryDirectory());
    const conflicted = await reflogClient(rebasing);
    const head = await git(rebasing, "rev-parse", "HEAD");
    await expect(
      conflicted.reset({ target: head, mode: "soft", expectedHead: head }),
    ).rejects.toMatchObject({
      _tag: "RepositoryRejected",
      reason: "Incompatible",
    });
  });
});

async function discardWarning(result: Promise<unknown>) {
  return ResetDiscardsChanges.parse(
    await result.catch((failure: unknown) => failure),
  );
}

async function reflogClient(path: string) {
  const environment = await openTestEnvironment();
  const repositoryId = (await environment.remember(path)).id;
  const routes = environment.routes(RepositoryReflogApi);
  const scope = { repositoryId, worktreePath: path };
  return {
    read: (ref: ReflogRef) => routes.read({ ...scope, ref }),
    reset: (command: Omit<ResetToCommit, "repositoryId" | "worktreePath">) =>
      routes.reset({ ...scope, ...command }),
  };
}

async function commitFile(path: string, content: string) {
  await writeFile(join(path, "file.txt"), content);
  await git(path, "add", "file.txt");
  await git(path, "commit", "-m", content.trim());
  return git(path, "rev-parse", "HEAD");
}

async function state(path: string) {
  return {
    head: await git(path, "rev-parse", "HEAD"),
    staged: await git(path, "diff", "--cached", "--name-only"),
    unstaged: await git(path, "diff", "--name-only"),
    content: await readFile(join(path, "file.txt"), "utf8"),
  };
}

async function temporaryRepository() {
  const path = join(await temporaryDirectory(), "repository");
  await createRepository(path);
  return path;
}

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "rebase reflog "));
  onTestFinished(() => removeTemporaryDirectory(directory));
  return realpath(directory);
}
