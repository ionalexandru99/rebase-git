import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { RepositoryPullApi } from "#contracts/repository-pull/repository-pull.contract.ts";
import {
  type PushBranch,
  type PushRejected,
  RepositoryPushApi,
} from "#contracts/repository-push/repository-push.contract.ts";
import {
  type RepositoryRefs,
  RepositoryRefsApi,
} from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  fakeRequests,
  idleOperation,
  rejected,
  respond,
  unanswered,
} from "#tests-support/fake-requests.ts";
import {
  branchUpToDate,
  commitId,
  fetchStatus,
  remoteBranchUpdated,
  remoteCommitId,
  remoteSyncRefs,
  repositoryId,
  repositoryScope,
} from "#tests-support/fixtures.ts";
import { render } from "#tests-support/render.tsx";
import { RemoteSync } from "#web/features/remote-sync/remote-sync.tsx";
import type { RequestOptions } from "#web/platform/query/environment-context.tsx";
import { RepositoryScopeProvider } from "#web/platform/query/repository-scope.tsx";

const divergedRefs = remoteSyncRefs("feature/444-push", {
  ahead: 3,
  behind: 2,
});
const scope = { repositoryId, worktreePath: "/repo" };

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
  refs: RepositoryRefs,
  respondTo: (
    command: PushBranch,
    options: RequestOptions,
  ) => Promise<PushRejected | null> = async () => null,
  verify: () => Promise<string | null> = async () => remoteCommitId,
) {
  const pushed = vi.fn<(command: PushBranch) => void>();
  const pulled = vi.fn<(branch: string) => void>();
  const requests = fakeRequests(
    idleOperation,
    respond(RepositoryRefsApi.read, async () => refs),
    respond(RepositoryPullApi.fetchStatus, async () => fetchStatus()),
    respond(RepositoryPullApi.fetch, async () => fetchStatus()),
    respond(RepositoryPullApi.pull, async (command) => {
      pulled(command.branch);
      return branchUpToDate;
    }),
    respond(RepositoryPushApi.verify, verify),
    respond(RepositoryPushApi.push, async (command, options) => {
      pushed(command);
      const failure = await respondTo(command, options);
      if (failure !== null) throw rejected(failure);
      return remoteBranchUpdated(command.destination);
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
    const f = await fixture(remoteSyncRefs("spike"));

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
    const f = await fixture(divergedRefs, async () => ({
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
        mode: { _tag: "ForceWithLease", expectedOid: remoteCommitId },
      }),
    );
  });

  it("offers Pull when the remote has commits the branch doesn't have", async () => {
    const f = await fixture(
      remoteSyncRefs("feature/444-push", { ahead: 1 }),
      async () => ({
        _tag: "PushRejected",
        reason: "NonFastForward",
        detail: "Updates were rejected because the remote contains work.",
      }),
    );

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
    await fixture(remoteSyncRefs("spike"), async () => ({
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
    const f = await fixture(remoteSyncRefs("spike"));
    window.dispatchEvent(new Event("offline"));
    try {
      await page.getByRole("button", { name: "Push spike" }).click();

      await expect.poll(() => f.pushed.mock.calls.length).toBe(1);
    } finally {
      window.dispatchEvent(new Event("online"));
    }
  });

  it("checks an uncertain push again without resending the commit", async () => {
    const verify = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(unanswered)
      .mockResolvedValue(commitId);
    const f = await fixture(remoteSyncRefs("spike"), pendingPush(), verify);

    await page.getByRole("button", { name: "Push spike" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();

    await page
      .getByRole("dialog", { name: "Couldn't verify origin/spike" })
      .getByRole("button", { name: "Verify" })
      .click();
    await expect.element(page.getByText("origin/spike updated")).toBeVisible();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(f.pushed).toHaveBeenCalledOnce();
  });

  it("keeps a running force push in its card across worktree changes and stops it from there", async () => {
    const aborted = vi.fn();
    const f = await fixture(divergedRefs, pendingPush(aborted));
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
    await expect.element(page.getByText("origin/main unchanged")).toBeVisible();
  });

  it("keeps a running push when the graph toolbar closes", async () => {
    const aborted = vi.fn();
    const f = await fixture(remoteSyncRefs("spike"), pendingPush(aborted));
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
