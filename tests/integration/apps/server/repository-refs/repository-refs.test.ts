import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  type CheckoutRepositoryRef,
  type RepositoryCheckedOut,
  RepositoryRefsApi,
} from "#contracts/repository-refs/repository-refs.contract.ts";
import type { EnvironmentEventPublisher } from "#server/adapters/environment-transport/environment-event-publisher.ts";
import type { GitCommandRunner } from "#server/adapters/local-git/git-commands.ts";
import { readRepositoryRefs } from "#server/features/repository-refs/git/read-repository-refs.ts";
import { acquireRepositoryChangePublisher } from "#server/features/repository-refs/repository-change-publisher.ts";
import { createRepository, git } from "#tests-support/git.ts";
import { waitForObservation } from "#tests-support/observation.ts";
import { interruptGit, openTestEnvironment } from "#tests-support/server.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";

describe("repository refs", () => {
  it("reads each remote provider", async () => {
    const fixture = await createFixture();
    await git(
      fixture.repositoryPath,
      "remote",
      "set-url",
      "origin",
      "git@github.com:alex/rebase.git",
    );
    await git(
      fixture.repositoryPath,
      "remote",
      "add",
      "upstream",
      "https://gitlab.com/team/rebase.git",
    );
    const result = await withRefsService(fixture, ({ refs }) => refs.read());
    expect(result.remoteProviders).toEqual([
      { remote: "origin", provider: "github" },
      { remote: "upstream", provider: "gitlab" },
    ]);
  });

  it("reads branches with tracking, worktrees, remotes, and tags", async () => {
    const fixture = await createFixture();

    const refs = await withRefsService(fixture, ({ refs }) => refs.read());

    expect(refs.logicalRepositoryId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(refs.worktrees).toEqual([
      expect.objectContaining({
        head: expect.objectContaining({ branch: "main" }),
        main: true,
        path: fixture.repositoryPath,
      }),
      expect.objectContaining({
        head: expect.objectContaining({ branch: "topic" }),
        main: false,
        path: fixture.worktreePath,
      }),
    ]);
    expect(refs.branches).toEqual(
      expect.arrayContaining([
        {
          name: "main",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
          upstream: { ahead: 0, behind: 0, gone: false, name: "origin/main" },
          worktreePath: fixture.repositoryPath,
        },
        {
          name: "feature",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
          upstream: {
            ahead: 1,
            behind: 0,
            gone: false,
            name: "origin/feature",
          },
        },
        {
          name: "topic",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
          worktreePath: fixture.worktreePath,
        },
      ]),
    );
    expect(refs.remoteBranches).toEqual(
      expect.arrayContaining([
        {
          name: "main",
          remote: "origin",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
        },
        {
          name: "remote-only",
          remote: "origin",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
        },
      ]),
    );
    expect(refs.tags).toEqual([
      { name: "v1.0.0", target: expect.stringMatching(/^[0-9a-f]{40}$/) },
    ]);
    expect(refs.truncated).toEqual({
      branches: false,
      remoteBranches: false,
      tags: false,
    });
  });

  it("restores staged, unstaged and untracked changes when checkout needs a stash", async () => {
    const fixture = await createFixture();
    const readme = join(fixture.repositoryPath, "README.md");
    await writeFile(join(fixture.repositoryPath, "notes.md"), "draft");
    await writeFile(readme, contents("staged"));
    await git(fixture.repositoryPath, "add", "README.md");
    await writeFile(readme, contents("edited"));

    const result = await withRefsService(fixture, ({ refs, repositoryId }) =>
      refs.checkout({
        repositoryId,
        target: { _tag: "LocalBranch", name: "feature" },
        worktreePath: fixture.repositoryPath,
      }),
    );

    expect(result).toMatchObject({
      head: { branch: "feature" },
      stash: "restored",
      worktreePath: fixture.repositoryPath,
    });
    await expect(
      readFile(join(fixture.repositoryPath, "notes.md"), "utf8"),
    ).resolves.toBe("draft");
    await expect(
      git(fixture.repositoryPath, "show", ":README.md"),
    ).resolves.toBe(contents("staged", "feature"));
    await expect(readFile(readme, "utf8")).resolves.toBe(
      contents("edited", "feature"),
    );
    await expect(git(fixture.repositoryPath, "stash", "list")).resolves.toBe(
      "",
    );
  });

  it("preserves a staged edit undone on disk when switching to a branch named like a file", async () => {
    const fixture = await createFixture();
    const readme = join(fixture.repositoryPath, "README.md");
    await git(fixture.repositoryPath, "branch", "README.md");
    await writeFile(readme, "staged");
    await git(fixture.repositoryPath, "add", "README.md");
    await writeFile(readme, contents("hello"));

    const result = await withRefsService(fixture, ({ refs, repositoryId }) =>
      refs.checkout({
        repositoryId,
        target: { _tag: "LocalBranch", name: "README.md" },
        worktreePath: fixture.repositoryPath,
      }),
    );

    expect(result).toMatchObject({
      head: { branch: "README.md" },
      stash: "none",
    });
    await expect(
      git(fixture.repositoryPath, "show", ":README.md"),
    ).resolves.toBe("staged");
    await expect(readFile(readme, "utf8")).resolves.toBe(contents("hello"));
  });

  it("keeps both snapshots in Stashes when only the staged edit conflicts", async () => {
    const fixture = await createFixture();
    const readme = join(fixture.repositoryPath, "README.md");
    await writeFile(readme, contents("hello", "staged"));
    await git(fixture.repositoryPath, "add", "README.md");
    await writeFile(readme, contents("working"));

    const result = await withRefsService(fixture, ({ refs, repositoryId }) =>
      refs.checkout({
        repositoryId,
        target: { _tag: "LocalBranch", name: "feature" },
        worktreePath: fixture.repositoryPath,
      }),
    );

    expect(result).toMatchObject({
      head: { branch: "feature" },
      stash: {
        oid: await git(fixture.repositoryPath, "rev-parse", "stash"),
        outcome: "IndexConflict",
      },
    });
    await expect(
      git(fixture.repositoryPath, "show", "stash^2:README.md"),
    ).resolves.toBe(contents("hello", "staged"));
    await expect(
      git(fixture.repositoryPath, "show", "stash:README.md"),
    ).resolves.toBe(contents("working"));
  });

  it("reports a backup when the edits are restored but dropping the stash fails", async () => {
    const fixture = await createFixture();
    const readme = join(fixture.repositoryPath, "README.md");
    await writeFile(readme, contents("edited"));

    const result = await withRefsService(
      fixture,
      ({ refs, repositoryId }) =>
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "feature" },
          worktreePath: fixture.repositoryPath,
        }),
      interruptGit("stash drop", false),
    );

    expect(result.stash).toEqual({
      oid: await git(fixture.repositoryPath, "rev-parse", "stash"),
      outcome: "Backup",
    });
    await expect(readFile(readme, "utf8")).resolves.toBe(
      contents("edited", "feature"),
    );
  });

  it("restores each worktree's own auto-stash when checkouts overlap", async () => {
    const fixture = await createFixture();
    await writeFile(join(fixture.repositoryPath, "README.md"), "user edit");
    await git(fixture.repositoryPath, "stash", "push", "-m", "user stash");
    await writeFile(
      join(fixture.repositoryPath, "README.md"),
      contents("main edit"),
    );
    await writeFile(
      join(fixture.worktreePath, "README.md"),
      contents("topic edit"),
    );
    await git(fixture.repositoryPath, "branch", "spare-main", "feature");
    await git(fixture.repositoryPath, "branch", "spare-topic", "feature");

    const results = await withRefsService(fixture, ({ refs, repositoryId }) =>
      Promise.all([
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "spare-main" },
          worktreePath: fixture.repositoryPath,
        }),
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "spare-topic" },
          worktreePath: fixture.worktreePath,
        }),
      ]),
    );

    expect(results.map((result) => result.stash)).toEqual([
      "restored",
      "restored",
    ]);
    await expect(
      readFile(join(fixture.repositoryPath, "README.md"), "utf8"),
    ).resolves.toBe(contents("main edit", "feature"));
    await expect(
      readFile(join(fixture.worktreePath, "README.md"), "utf8"),
    ).resolves.toBe(contents("topic edit", "feature"));
    await expect(
      git(fixture.repositoryPath, "stash", "list", "--format=%s"),
    ).resolves.toBe("On main: user stash");
  });

  it("restores its own auto-stash when a foreign stash lands right after it", async () => {
    const fixture = await createFixture();
    await writeFile(
      join(fixture.repositoryPath, "README.md"),
      contents("mine"),
    );
    const racing = (local: GitCommandRunner): GitCommandRunner => ({
      ...local,
      run: async (command) => {
        const output = await local.run(command);
        if (
          command.arguments[0] === "stash" &&
          command.arguments[1] === "push"
        ) {
          await writeFile(join(fixture.repositoryPath, "notes.md"), "theirs");
          await git(
            fixture.repositoryPath,
            "stash",
            "push",
            "-u",
            "-m",
            "foreign",
          );
        }
        return output;
      },
    });

    const result = await withRefsService(
      fixture,
      ({ refs, repositoryId }) =>
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "feature" },
          worktreePath: fixture.repositoryPath,
        }),
      racing,
    );

    expect(result).toMatchObject({
      head: { branch: "feature" },
      stash: "restored",
    });
    await expect(
      readFile(join(fixture.repositoryPath, "README.md"), "utf8"),
    ).resolves.toBe(contents("mine", "feature"));
    await expect(
      git(fixture.repositoryPath, "stash", "list", "--format=%s"),
    ).resolves.toBe("On main: foreign");
  });

  it("refuses to check out a branch that another worktree holds", async () => {
    const fixture = await createFixture();

    await expect(
      withRefsService(fixture, ({ refs, repositoryId }) =>
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "topic" },
          worktreePath: fixture.repositoryPath,
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "BranchCheckedOutElsewhere",
      name: "topic",
      worktreePath: fixture.worktreePath,
    });
  });

  it("creates a tracking branch from a remote branch and detaches on tags", async () => {
    const fixture = await createFixture();

    const results = await withRefsService(fixture, ({ refs, repositoryId }) =>
      (async () => {
        const tracked = await refs.checkout({
          repositoryId,
          target: {
            _tag: "RemoteBranch",
            name: "remote-only",
            remote: "origin",
          },
          worktreePath: fixture.repositoryPath,
        });
        const detached = await refs.checkout({
          repositoryId,
          target: { _tag: "Tag", name: "v1.0.0" },
          worktreePath: fixture.repositoryPath,
        });
        return { detached, refs: await refs.read(), tracked };
      })(),
    );

    expect(results.tracked).toMatchObject({
      head: { branch: "remote-only" },
      stash: "none",
    });
    expect(results.detached.head.branch).toBeUndefined();
    expect(results.refs.branches).toEqual(
      expect.arrayContaining([
        {
          name: "remote-only",
          target: expect.stringMatching(/^[0-9a-f]{40}$/),
          upstream: {
            ahead: 0,
            behind: 0,
            gone: false,
            name: "origin/remote-only",
          },
        },
      ]),
    );
  });

  it("detaches on a remote branch when the local branch tracks another remote", async () => {
    const fixture = await createFixture();
    await git(
      fixture.repositoryPath,
      "remote",
      "add",
      "upstream",
      fixture.originPath,
    );
    await git(fixture.repositoryPath, "fetch", "upstream");

    const result = await withRefsService(fixture, ({ refs, repositoryId }) =>
      refs.checkout({
        repositoryId,
        target: { _tag: "RemoteBranch", name: "feature", remote: "upstream" },
        worktreePath: fixture.repositoryPath,
      }),
    );

    expect(result.head.branch).toBeUndefined();
    await expect(
      git(fixture.repositoryPath, "rev-parse", "upstream/feature"),
    ).resolves.toBe(result.head.commit);
  });

  it("returns typed failures for unknown worktrees and refs", async () => {
    const fixture = await createFixture();

    await expect(
      withRefsService(fixture, ({ refs, repositoryId }) =>
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "feature" },
          worktreePath: join(fixture.root, "elsewhere"),
        }),
      ),
    ).rejects.toMatchObject({ _tag: "RepositoryRejected", reason: "Missing" });
    await expect(
      withRefsService(fixture, ({ refs, repositoryId }) =>
        refs.checkout({
          repositoryId,
          target: { _tag: "LocalBranch", name: "missing" },
          worktreePath: fixture.repositoryPath,
        }),
      ),
    ).rejects.toMatchObject({ _tag: "RefMissing", name: "missing" });
  });

  it("publishes an Environment change when refs change on disk", async () => {
    const fixture = await createFixture();
    const changed = vi.fn();

    await withRefsService(fixture, async ({ events, refs }) => {
      events.subscribe(changed);
      await refs.read();
      await waitForObservation(
        () => expect(changed).toHaveBeenCalled(),
        () => git(fixture.repositoryPath, "branch", "-f", "watched-branch"),
      );
    });
  });

  it("publishes an index change without a ref change when files are staged", async () => {
    const fixture = await createFixture();
    const changed = vi.fn();

    await withRefsService(fixture, async ({ events, refs, repositoryId }) => {
      events.subscribe(changed);
      await refs.read();
      let stages = 0;
      await waitForObservation(
        () =>
          expect(changed).toHaveBeenCalledWith(
            expect.any(Number),
            [repositoryId],
            "Index",
          ),
        async () => {
          stages += 1;
          await writeFile(
            join(fixture.repositoryPath, "staged.txt"),
            `staged ${stages}\n`,
          );
          await git(fixture.repositoryPath, "add", "staged.txt");
        },
      );
    });

    expect(changed).not.toHaveBeenCalledWith(
      expect.any(Number),
      expect.anything(),
      "Refs",
    );
  });
});

async function withRefsService<Value>(
  fixture: Fixture,
  use: (dependencies: {
    readonly events: EnvironmentEventPublisher;
    readonly refs: {
      readonly checkout: (
        command: CheckoutRepositoryRef,
      ) => Promise<RepositoryCheckedOut>;
      readonly read: () => ReturnType<typeof readRepositoryRefs>;
    };
    readonly repositoryId: string;
  }) => Promise<Value>,
  git?: (git: GitCommandRunner) => GitCommandRunner,
) {
  const environment = await openTestEnvironment({ git });
  const repository = await environment.remember(fixture.repositoryPath);
  const { checkout } = environment.routes(RepositoryRefsApi);
  const changes = await acquireRepositoryChangePublisher(
    environment.git,
    environment.watcher,
    environment.events,
  );
  try {
    return await use({
      events: environment.events,
      refs: {
        checkout,
        read: async () => {
          await changes.watch(repository);
          return readRepositoryRefs(environment.git, repository);
        },
      },
      repositoryId: repository.id,
    });
  } finally {
    changes.close();
  }
}

function contents(first: string, last = "main") {
  return `${first}\n1\n2\n3\n4\n${last}`;
}

async function createFixture(): Promise<Fixture> {
  const root = await createTemporaryDirectory();
  const originPath = join(root, "origin.git");
  const repositoryPath = join(root, "repository");
  const worktreePath = join(root, "topic worktree");
  await mkdir(originPath);
  await git(originPath, "init", "--bare", "-b", "main");
  await createRepository(repositoryPath, { commits: [] });
  await git(repositoryPath, "remote", "add", "origin", originPath);
  await writeFile(join(repositoryPath, "README.md"), contents("hello"));
  await git(repositoryPath, "add", "README.md");
  await git(repositoryPath, "commit", "--allow-empty", "-m", "initial");
  await git(repositoryPath, "push", "-u", "origin", "main");
  await git(repositoryPath, "tag", "v1.0.0");
  await git(repositoryPath, "checkout", "-b", "feature");
  await writeFile(
    join(repositoryPath, "README.md"),
    contents("hello", "feature"),
  );
  await git(repositoryPath, "commit", "-am", "feature base");
  await git(repositoryPath, "push", "-u", "origin", "feature");
  await git(repositoryPath, "commit", "--allow-empty", "-m", "feature ahead");
  await git(repositoryPath, "checkout", "-b", "remote-only");
  await git(repositoryPath, "push", "-u", "origin", "remote-only");
  await git(repositoryPath, "checkout", "main");
  await git(repositoryPath, "branch", "-D", "remote-only");
  await git(repositoryPath, "worktree", "add", worktreePath, "-b", "topic");
  return { originPath, repositoryPath, root, worktreePath };
}

async function createTemporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "rebase refs "));
  onTestFinished(() => removeTemporaryDirectory(directory));
  return realpath(directory);
}

interface Fixture {
  readonly originPath: string;
  readonly repositoryPath: string;
  readonly root: string;
  readonly worktreePath: string;
}
