import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { RepositoryPullApi } from "#contracts/repository-pull/repository-pull.contract.ts";
import {
  type CheckoutRepositoryRef,
  type RepositoryCheckedOut,
  type RepositoryRefs,
  RepositoryRefsApi,
  type RepositoryRefTarget,
} from "#contracts/repository-refs/repository-refs.contract.ts";
import { BranchesSidebarFixture } from "#tests-support/branches-sidebar-fixture.tsx";
import {
  type FakeRoute,
  fakeRequests,
  idleOperation,
  rejected,
  respond,
  unanswered,
} from "#tests-support/fake-requests.ts";
import {
  commitId,
  fetchStatus,
  mainAndTopicWorktrees,
  mainPath,
  repositoryId,
  repositoryRefs,
  repositoryScope,
  topicPath,
  upstream,
} from "#tests-support/fixtures.ts";
import { render, testChanges } from "#tests-support/render.tsx";
import { historyRefKey } from "#web/features/commit-graph/scope/history-scope.ts";
import {
  type RepositoryScope,
  RepositoryScopeProvider,
} from "#web/platform/query/repository-scope.tsx";

describe("branches sidebar", () => {
  beforeEach(() => localStorage.removeItem("rebase:branches-view:v1"));

  it("scrolls every section in one list with their headers pinned and moves through them with the keyboard", async () => {
    const current = refs();
    const numbered = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        name: `${prefix}-${String(index).padStart(2, "0")}`,
      }));
    const { screen } = await renderSidebar({
      refs: {
        ...current,
        branches: [...current.branches, ...numbered("local", 40)],
        remoteBranches: numbered("remote", 30).map((branch) => ({
          ...branch,
          remote: "origin",
        })),
        truncated: { ...current.truncated, tags: true },
      },
    });
    const tree = screen.getByRole("tree", { name: "Branches" });
    const local = tree.getByRole("treeitem", {
      name: "Local (43)",
      exact: true,
    });
    const origin = tree.getByRole("treeitem", {
      name: "origin (30)",
      exact: true,
    });
    const tags = tree.getByRole("treeitem", { name: "Tags (1+)", exact: true });
    const bounds = (element: { element: () => Element }) =>
      element.element().getBoundingClientRect();
    const fromTop = (element: { element: () => Element }) =>
      bounds(element).top - bounds(tree).top;
    const fromBottom = (element: { element: () => Element }) =>
      bounds(tree).bottom - bounds(element).bottom;
    await expect.element(tags).toBeVisible();
    expect(fromBottom(tags)).toBeGreaterThanOrEqual(0);
    expect(fromBottom(tags)).toBeLessThan(12);
    expect(fromTop(local)).toBeGreaterThanOrEqual(0);
    expect(fromTop(local)).toBeLessThan(4);

    await origin.click();
    await expect.element(origin).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => Math.abs(fromTop(origin))).toBeLessThan(4);
    expect(fromBottom(tags)).toBeGreaterThanOrEqual(0);
    expect(fromBottom(tags)).toBeLessThan(12);

    tree.element().focus();
    await userEvent.keyboard("{End}");
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", tags.element().id);
    await expect.element(tags).toBeVisible();
    await userEvent.keyboard("{ArrowUp}".repeat(31));
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", origin.element().id);
    await userEvent.keyboard("{ArrowUp}");
    const lastLocal = tree.getByRole("treeitem", {
      name: "topic, linked worktree",
    });
    await expect.element(lastLocal).toBeVisible();
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", lastLocal.element().id);
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", origin.element().id);
  });

  it("switches views with arrow keys and remembers the choice after remounting", async () => {
    const { screen } = await renderSidebar();
    const treeView = screen.getByRole("radio", { name: "Tree view" });
    const linearView = screen.getByRole("radio", { name: "Linear view" });
    await expect.element(treeView).toBeChecked();
    treeView.element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(linearView).toBeChecked();
    await screen.unmount();
    const reopened = await renderSidebar();
    await expect
      .element(reopened.screen.getByRole("radio", { name: "Linear view" }))
      .toBeChecked();
  });

  it("navigates nested folders and checks out the full branch name", async () => {
    const { screen, checkouts } = await renderSidebar({ refs: nestedRefs() });
    const tree = screen.getByRole("tree", { name: "Branches" });
    const feature = tree.getByRole("treeitem", {
      name: "feature",
      exact: true,
    });
    await feature.click();
    tree.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    const api = tree.getByRole("treeitem", {
      name: "feature/api",
      exact: true,
    });
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", api.element().id);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    const alpha = tree.getByRole("treeitem", { name: "feature/api/alpha" });
    await expect.element(alpha).toHaveAttribute("aria-level", "4");
    await expect.element(alpha).toHaveTextContent("alpha");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => checkouts)
      .toHaveBeenLastCalledWith({
        _tag: "LocalBranch",
        name: "feature/api/alpha",
      });
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect.element(api).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", feature.element().id);
    const filter = screen.getByRole("textbox", { name: "Filter branches" });
    await filter.fill("api/alpha");
    await expect.element(alpha).toBeVisible();
    await expect.element(api).toHaveAttribute("aria-expanded", "true");
  });

  it("right-aligns compact sync counts and keeps exact counts in their labels", async () => {
    const current = refs();
    const withUpstream = (
      sync: Parameters<typeof upstream>[1],
    ): RepositoryRefs => ({
      ...current,
      branches: current.branches.map((branch) =>
        branch.name === "feature"
          ? { ...branch, upstream: upstream("origin/feature", sync) }
          : branch,
      ),
    });
    const { screen, publish } = await renderSidebar({
      refs: withUpstream({ ahead: 2, behind: 79 }),
    });
    const feature = screen.getByRole("treeitem", { name: "feature" });
    await expect
      .element(feature.getByRole("img", { name: "2 commits to push" }))
      .toHaveTextContent("2↑");
    const pull = feature.getByRole("img", { name: "79 commits to pull" });
    await expect.element(pull).toHaveTextContent("79↓");
    expect(
      feature.element().getBoundingClientRect().right -
        pull.element().getBoundingClientRect().right,
    ).toBeLessThan(8);

    publish(withUpstream({ ahead: 12_400, behind: 1_240 }));
    await expect
      .element(feature.getByRole("img", { name: "1240 commits to pull" }))
      .toHaveTextContent("1.2k↓");
    await expect
      .element(feature.getByRole("img", { name: "12400 commits to push" }))
      .toHaveTextContent("12k↑");

    publish(withUpstream({ gone: true }));
    await expect
      .element(
        screen.getByRole("treeitem", {
          name: "feature, remote branch deleted",
        }),
      )
      .toHaveTextContent("feature");
  });

  it("keeps a single click as focus and checks out on double click", async () => {
    const { checkouts, screen } = await renderSidebar();
    const tree = screen.getByRole("tree", { name: "Branches" });
    const feature = tree.getByRole("treeitem", { name: "feature" });

    await feature.click();
    await expect.element(feature).toHaveAttribute("aria-selected", "true");

    await feature.dblClick();
    await expect.poll(() => checkouts).toHaveBeenCalledOnce();
    await expect.element(tree).toHaveAttribute("aria-busy", "false");
    expect(checkouts).toHaveBeenCalledOnce();
    expect(checkouts).toHaveBeenCalledWith({
      _tag: "LocalBranch",
      name: "feature",
    });

    await feature.click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Checkout" }).click();
    await expect.poll(() => checkouts).toHaveBeenCalledTimes(2);
    await expect.element(tree).toHaveAttribute("aria-busy", "false");
    expect(checkouts).toHaveBeenLastCalledWith({
      _tag: "LocalBranch",
      name: "feature",
    });
  });

  it("fast-forwards a tracked branch that is not checked out from its menu with pointer and keyboard", async () => {
    const current = refs();
    const tracked: RepositoryRefs = {
      ...current,
      branches: current.branches.map((branch) =>
        branch.name === "feature"
          ? {
              ...branch,
              upstream: upstream("origin/feature", { behind: 2 }),
            }
          : branch,
      ),
    };
    const pulls = pullRequests();
    const { screen } = await renderSidebar({
      refs: tracked,
      routes: pulls.routes,
    });
    const tree = screen.getByRole("tree", { name: "Branches" });

    await tree
      .getByRole("treeitem", { name: "main, current branch" })
      .click({ button: "right" });
    await expect
      .element(screen.getByRole("menuitem", { name: /^Rename/ }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("menuitem", { name: "Checkout" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("menuitem", { name: /^(Pull|Fast-forward)/ }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    const feature = tree.getByRole("treeitem", { name: "feature" });
    await feature.click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Fast-forward" }).click();
    await expect.poll(() => pulls.pulled).toHaveBeenLastCalledWith("feature");

    await feature.click({ button: "right" });
    await expect
      .element(screen.getByRole("menuitem", { name: "Fast-forward" }))
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    pulls.finish();

    tree.element().focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await screen.getByRole("menuitem", { name: "Fast-forward" }).click();
    await expect.poll(() => pulls.pulled).toHaveBeenCalledTimes(2);
  });

  it("adds and removes refs from history with pointer and keyboard", async () => {
    const { onToggleHistoryRef, screen } = await renderSidebar({
      selectedHistoryRefKeys: new Set([
        historyRefKey({ _tag: "LocalBranch", name: "main" }),
      ]),
    });

    await screen
      .getByRole("button", { name: "Add feature to history" })
      .click();
    expect(onToggleHistoryRef).toHaveBeenCalledWith({
      _tag: "LocalBranch",
      name: "feature",
    });

    const tree = screen.getByRole("tree", { name: "Branches" });
    await tree.getByRole("treeitem", { name: "main, current branch" }).click();
    tree.element().focus();
    await userEvent.keyboard(" ");
    expect(onToggleHistoryRef).toHaveBeenLastCalledWith({
      _tag: "LocalBranch",
      name: "main",
    });
    await expect
      .element(screen.getByRole("button", { name: "Remove main from history" }))
      .toBeVisible();
  });

  it("filters rows and switches ref scopes", async () => {
    const { screen } = await renderSidebar();
    const filter = screen.getByRole("textbox", { name: "Filter branches" });

    await filter.fill("feat");
    await expect
      .element(screen.getByRole("treeitem", { name: "feature" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: /main/ }))
      .not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await expect.element(filter).toHaveValue("");
    const clear = screen.getByRole("button", { name: "Clear filter" });
    await expect.element(clear).not.toBeInTheDocument();

    await filter.fill("feat");
    await clear.click();
    await expect.element(filter).toHaveValue("");
    await expect.element(filter).toHaveFocus();
    await expect.element(clear).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Branch scope, All" }).click();
    await screen.getByRole("menuitemradio", { name: "Tags" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Branch scope, Tags" }))
      .toHaveTextContent("Tags");
    await expect
      .element(screen.getByRole("treeitem", { name: "v1.0.0" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("treeitem", { name: /main/ }))
      .not.toBeInTheDocument();

    await filter.fill("missing");
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("No tags match.");
  });

  it("connects tree focus, navigation, expansion, and activation", async () => {
    const switchWorktree = vi.fn<(worktreePath: string) => void>();
    const { screen } = await renderSidebar({ switchWorktree });
    const tree = screen.getByRole("tree", { name: "Branches" });
    const main = tree.getByRole("treeitem", {
      name: "main, current branch",
    });
    await expect.element(main).toBeVisible();
    await screen.getByRole("textbox", { name: "Filter branches" }).click();
    await userEvent.keyboard("{ArrowDown}");

    await expect.element(tree).toHaveFocus();
    await expect.element(main).toBeVisible();
    await expect
      .element(tree)
      .toHaveAttribute("aria-activedescendant", main.element().id);

    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(switchWorktree).toHaveBeenCalledWith(topicPath);

    await userEvent.keyboard("{End}{ArrowRight}");
    await expect
      .element(screen.getByRole("treeitem", { name: "v1.0.0" }))
      .toBeVisible();
  });

  it("renders idle, loading, fetch error, and retry states", async () => {
    const reads: PromiseWithResolvers<RepositoryRefs>[] = [];
    const requests = fakeRequests(
      idleOperation,
      respond(RepositoryRefsApi.read, () => {
        const read = Promise.withResolvers<RepositoryRefs>();
        reads.push(read);
        return read.promise;
      }),
    );
    const view = (scope: RepositoryScope | undefined) => (
      <RepositoryScopeProvider scope={scope}>
        <div style={{ height: 480, width: 320 }}>
          <BranchesSidebarFixture />
        </div>
      </RepositoryScopeProvider>
    );
    const screen = await render(view(undefined), { environment: { requests } });

    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("No repository selected.");

    await screen.rerender(view(repositoryScope({ repositoryId })));
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Loading branches…");

    await expect.poll(() => reads.length).toBe(1);
    reads[0]?.reject(unanswered);
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("The server stopped responding.");
    await screen.getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => reads.length).toBe(2);
  });

  it("identifies a leftover backup without suggesting the edits still need restoring", async () => {
    const { screen } = await renderSidebar({
      stash: { oid: commitId, outcome: "Backup" },
    });

    await screen.getByRole("treeitem", { name: "feature" }).dblClick();

    await expect
      .element(screen.getByText(/Local changes restored\. Backup in Stashes/))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Before checking out feature.*aaaaaaaa/))
      .toBeVisible();
  });

  it("reports conflicts and the retained stash even when checkout fails", async () => {
    const { screen } = await renderSidebar({
      routes: [
        respond(RepositoryRefsApi.checkout, async () => {
          throw rejected({
            _tag: "CheckoutStashKept",
            stash: { oid: commitId, outcome: "Conflicts", conflicts: 2 },
          });
        }),
      ],
    });

    await screen.getByRole("treeitem", { name: "feature" }).dblClick();

    await expect
      .element(screen.getByText("Couldn't switch branches"))
      .toBeVisible();
    await expect
      .element(screen.getByText(/2 files have conflicts.*aaaaaaaa/))
      .toBeVisible();
  });

  it("announces checkout progress and failures and ignores another checkout while one runs", async () => {
    const refusal = rejected({
      _tag: "CheckoutRejected",
      reason: "LocalChanges",
    });
    let answer = (): Promise<RepositoryCheckedOut> => Promise.reject(refusal);
    const checkouts = vi.fn(() => answer());
    const { screen } = await renderSidebar({
      routes: [respond(RepositoryRefsApi.checkout, checkouts)],
    });
    const tree = screen.getByRole("tree", { name: "Branches" });
    const feature = tree.getByRole("treeitem", { name: "feature" });

    await feature.dblClick();
    await expect
      .element(screen.getByText("Couldn't switch branches"))
      .toBeVisible();
    await expect
      .element(screen.getByText("Local changes would be overwritten."))
      .toBeVisible();
    await expect.element(feature).toHaveAttribute("aria-selected", "true");

    answer = () => new Promise(() => undefined);
    await feature.dblClick();
    await expect.element(tree).toHaveAttribute("aria-busy", "true");
    await feature.dblClick();
    expect(checkouts).toHaveBeenCalledTimes(2);
  });
});

function pullRequests() {
  const pulled = vi.fn<(branch: string) => void>();
  let finish = () => {};
  const status = fetchStatus();
  return {
    pulled,
    finish: () => finish(),
    routes: [
      respond(RepositoryPullApi.fetchStatus, async () => status),
      respond(RepositoryPullApi.fetch, async () => status),
      respond(RepositoryPullApi.pull, async (command) => {
        pulled(command.branch);
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { outcome: "FastForwarded" as const, stashKept: false };
      }),
    ],
  };
}

async function renderSidebar({
  refs: initial = refs(),
  routes = [],
  selectedHistoryRefKeys,
  stash = "none",
  switchWorktree,
}: {
  readonly refs?: RepositoryRefs;
  readonly routes?: readonly FakeRoute[];
  readonly selectedHistoryRefKeys?: ReadonlySet<string>;
  readonly stash?: RepositoryCheckedOut["stash"];
  readonly switchWorktree?: (worktreePath: string) => void;
} = {}) {
  let current = initial;
  const changes = testChanges();
  const checkouts = vi.fn<(target: RepositoryRefTarget) => void>();
  const onToggleHistoryRef = vi.fn<(target: RepositoryRefTarget) => void>();
  const checkout = respond(
    RepositoryRefsApi.checkout,
    async (command: CheckoutRepositoryRef): Promise<RepositoryCheckedOut> => {
      checkouts(command.target);
      return {
        head: { branch: command.target.name, commit: commitId },
        stash,
        worktreePath: command.worktreePath,
      };
    },
  );
  const screen = await render(
    <RepositoryScopeProvider
      scope={repositoryScope({
        repositoryId,
        worktreePath: mainPath,
        ...(switchWorktree === undefined ? {} : { switchWorktree }),
      })}
    >
      <div style={{ height: 480, width: 320 }}>
        <BranchesSidebarFixture
          onToggleHistoryRef={onToggleHistoryRef}
          {...(selectedHistoryRefKeys === undefined
            ? {}
            : { selectedHistoryRefKeys })}
        />
      </div>
    </RepositoryScopeProvider>,
    {
      environment: {
        requests: fakeRequests(
          idleOperation,
          respond(RepositoryRefsApi.read, async () => current),
          ...routes,
          checkout,
        ),
      },
      queryClient: changes.queryClient,
    },
  );
  return {
    screen,
    checkouts,
    onToggleHistoryRef,
    publish: (next: RepositoryRefs) => {
      current = next;
      changes.publish([repositoryId], "Refs");
    },
  };
}

function refs(): RepositoryRefs {
  return repositoryRefs({
    branches: [
      { name: "main", worktreePath: mainPath },
      { name: "feature" },
      { name: "topic", worktreePath: topicPath },
    ],
    remoteBranches: [{ name: "release", remote: "origin" }],
    tags: [{ name: "v1.0.0" }],
    worktrees: mainAndTopicWorktrees(),
  });
}

function nestedRefs(): RepositoryRefs {
  const current = refs();
  return {
    ...current,
    branches: [
      ...current.branches.filter((branch) => branch.name !== "feature"),
      { name: "feature/zeta" },
      { name: "feature/api/zeta" },
      { name: "feature/api/alpha" },
      { name: "bugfix/login" },
    ],
  };
}
