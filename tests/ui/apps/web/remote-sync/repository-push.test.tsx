import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { RepositoryPullApi } from "#contracts/repository-pull/repository-pull.contract.ts";
import {
  type PushBranch,
  type PushRejected,
  RepositoryPushApi,
} from "#contracts/repository-push/repository-push.contract.ts";
import {
  type LocalBranch,
  RepositoryRefsApi,
} from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  fakeRequests,
  idleOperation,
  rejected,
  respond,
} from "#tests-support/fake-requests.ts";
import {
  fetchStatus,
  repositoryId,
  repositoryRefs,
  repositoryScope,
  upstream,
  worktree,
} from "#tests-support/fixtures.ts";
import { render } from "#tests-support/render.tsx";
import { RemoteSync } from "#web/features/remote-sync/remote-sync.tsx";
import type { RequestOptions } from "#web/platform/query/environment-context.tsx";
import { RepositoryScopeProvider } from "#web/platform/query/repository-scope.tsx";

const reviewed = "9c1e2f71".padEnd(40, "0");
const scope = { repositoryId, worktreePath: "/repo" };

function tracked(ahead: number, behind: number): LocalBranch {
  return {
    name: "feature/444-push",
    upstream: upstream("origin/main", { ahead, behind }),
  };
}

async function reviewForcePush() {
  const diverged = page.getByRole("button", {
    name: /Diverged.*3 ahead.*2 behind/,
  });
  await expect.element(diverged).toMatchTextContent("Diverged");
  await diverged.click();
  await page.getByRole("menuitem", { name: "Force push…" }).click();
  return page.getByRole("alertdialog", { name: "Force push to origin/main?" });
}

function pendingPush(aborted: () => void = () => {}) {
  return (_command: PushBranch, { signal }: RequestOptions) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () => {
        aborted();
        reject(signal.reason);
      });
    });
}

async function fixture(
  branch: LocalBranch,
  respondTo: (
    command: PushBranch,
    options: RequestOptions,
  ) => Promise<PushRejected | null> = async () => null,
) {
  const pushed = vi.fn<(command: PushBranch) => void>();
  const pulled = vi.fn<(branch: string) => void>();
  const requests = fakeRequests(
    idleOperation,
    respond(RepositoryRefsApi.read, async () =>
      repositoryRefs({
        branches: [branch],
        remoteProviders: [
          { remote: "fork", provider: "git" },
          { remote: "origin", provider: "git" },
        ],
        remoteBranches: [{ remote: "origin", name: "main", target: reviewed }],
        worktrees: [worktree("/repo", branch.name)],
      }),
    ),
    respond(RepositoryPullApi.fetchStatus, async () => fetchStatus()),
    respond(RepositoryPullApi.fetch, async () => fetchStatus()),
    respond(RepositoryPullApi.pull, async (command) => {
      pulled(command.branch);
      return { outcome: "UpToDate", stashKept: false } as const;
    }),
    respond(RepositoryPushApi.push, async (command, options) => {
      pushed(command);
      const failure = await respondTo(command, options);
      if (failure !== null) throw rejected(failure);
      return { destination: command.destination, target: reviewed };
    }),
  );
  const tree = (worktreePath: string, toolbar = true) => (
    <RepositoryScopeProvider
      scope={repositoryScope({ ...scope, worktreePath })}
    >
      <RemoteSync>{(actions) => (toolbar ? actions : null)}</RemoteSync>
    </RepositoryScopeProvider>
  );
  const view = await render(tree(scope.worktreePath), {
    environment: { requests },
  });
  return {
    pushed,
    pulled,
    closeToolbar: () => view.rerender(tree(scope.worktreePath, false)),
    switchWorktree: (worktreePath: string) => view.rerender(tree(worktreePath)),
  };
}

describe("repository push", () => {
  it("pushes a branch without an upstream to origin and tracks it", async () => {
    const f = await fixture({ name: "spike" });

    await page.getByRole("button", { name: "Push spike" }).click();

    await expect
      .element(page.getByText("Pushed", { exact: true }))
      .toBeVisible();
    expect(f.pushed).toHaveBeenCalledWith({
      ...scope,
      branch: "spike",
      destination: { remote: "origin", branch: "spike" },
      setUpstream: true,
      mode: { _tag: "FastForward" },
    });
  });

  it("asks before replacing a diverged branch and reports a moved remote without retrying", async () => {
    const f = await fixture(tracked(3, 2), async () => ({
      _tag: "PushRejected",
      reason: "LeaseRejected",
      detail: "The remote branch moved after you reviewed it.",
    }));

    const confirmation = await reviewForcePush();
    await expect
      .element(confirmation)
      .toMatchTextContent(
        "Pushing feature/444-push will remove 2 remote-only commits from the remote branch.",
      );
    await expect
      .element(confirmation.getByRole("button", { name: "Cancel" }))
      .toHaveFocus();
    expect(f.pushed).not.toHaveBeenCalled();
    await confirmation.getByRole("button", { name: "Force push" }).click();

    await expect
      .element(
        page.getByText("The remote branch moved since your last fetch.", {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(f.pushed).toHaveBeenCalledOnce();
    expect(f.pushed).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: { remote: "origin", branch: "main" },
        mode: { _tag: "ForceWithLease", expectedOid: reviewed },
      }),
    );
  });

  it("offers Pull when the remote has commits the branch doesn't have", async () => {
    const f = await fixture(tracked(1, 0), async () => ({
      _tag: "PushRejected",
      reason: "NonFastForward",
      detail: "Updates were rejected because the remote contains work.",
    }));

    await page
      .getByRole("button", {
        name: "Push 1 commits to origin/main",
      })
      .click();
    await page
      .getByRole("dialog", { name: "Couldn't push" })
      .getByRole("button", { name: "Pull" })
      .click();

    await expect.poll(() => f.pulled).toHaveBeenCalledWith("feature/444-push");
  });

  it("offers no Pull when a branch without an upstream is rejected", async () => {
    await fixture({ name: "spike" }, async () => ({
      _tag: "PushRejected",
      reason: "NonFastForward",
      detail: "Updates were rejected because the remote contains work.",
    }));

    await page.getByRole("button", { name: "Push spike" }).click();

    await expect
      .element(page.getByText("The remote has commits you don't have."))
      .toBeVisible();
    await expect
      .element(
        page
          .getByRole("dialog", { name: "Couldn't push" })
          .getByRole("button", { name: "Pull" }),
      )
      .not.toBeInTheDocument();
  });

  it("pushes while the browser reports that it is offline", async () => {
    const f = await fixture({ name: "spike" });
    window.dispatchEvent(new Event("offline"));
    try {
      await page.getByRole("button", { name: "Push spike" }).click();

      await expect.poll(() => f.pushed.mock.calls.length).toBe(1);
    } finally {
      window.dispatchEvent(new Event("online"));
    }
  });

  it("cancels a running push from its notification without reporting a failure", async () => {
    await fixture({ name: "spike" }, pendingPush());
    const progress = page.getByRole("dialog", { name: "Pushing" });

    await page.getByRole("button", { name: "Push spike" }).click();
    await expect.element(progress).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    await expect
      .element(page.getByRole("button", { name: "Push spike" }))
      .toBeEnabled();
    await expect.element(progress).not.toBeInTheDocument();
    await expect
      .element(page.getByText("The request was cancelled."))
      .not.toBeInTheDocument();
  });

  it("keeps a running force push in its card across worktree changes and stops it from there", async () => {
    const aborted = vi.fn();
    const f = await fixture(tracked(3, 2), pendingPush(aborted));
    const confirmation = await reviewForcePush();
    const progress = confirmation.getByRole("button", {
      name: "Force pushing",
    });

    await expect.element(confirmation).toBeVisible();
    await f.switchWorktree("/other");
    await expect.element(confirmation).not.toBeInTheDocument();

    await f.switchWorktree("/repo");
    await reviewForcePush();
    await confirmation.getByRole("button", { name: "Force push" }).click();
    await expect.element(progress).toBeVisible();
    await f.switchWorktree("/other");

    await expect.element(progress).toBeVisible();
    expect(aborted).not.toHaveBeenCalled();

    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect.element(confirmation).not.toBeInTheDocument();
    expect(aborted).toHaveBeenCalledOnce();
  });

  it("keeps a running push when the graph toolbar closes", async () => {
    const aborted = vi.fn();
    const f = await fixture({ name: "spike" }, pendingPush(aborted));
    const pushButton = page.getByRole("button", { name: "Push spike" });
    const progress = page.getByRole("dialog", { name: "Pushing" });

    await pushButton.click();
    await expect.element(progress).toBeVisible();
    await f.closeToolbar();

    await expect.element(pushButton).not.toBeInTheDocument();
    await expect.element(progress).toBeVisible();
    expect(aborted).not.toHaveBeenCalled();
  });
});
