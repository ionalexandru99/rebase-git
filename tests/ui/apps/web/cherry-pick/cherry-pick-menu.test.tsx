import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { CommitInspectionApi } from "#contracts/commit-inspection/commit-inspection.contract.ts";
import type { RouteInput } from "#contracts/environment-connection/environment-route.contract.ts";
import { RepositoryChangesApi } from "#contracts/repository-changes/repository-changes.contract.ts";
import {
  type OperationStarted,
  RepositoryOperationsApi,
} from "#contracts/repository-operations/repository-operations.contract.ts";
import { RepositoryRefsApi } from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  CommitGraphFixture,
  history,
  historyOid,
  historyReader,
  mergeHistory,
} from "#tests-support/commit-graph-fixture.tsx";
import {
  fakeRequests,
  idleOperation,
  respond,
} from "#tests-support/fake-requests.ts";
import {
  changedFile,
  commitId,
  commitInspection,
  mainPath,
  repositoryChanges,
  repositoryOperation,
  repositoryRefs,
  repositoryScope,
  worktree,
} from "#tests-support/fixtures.ts";
import type { FakeRepositoryHistory } from "#tests-support/history.ts";
import { render } from "#tests-support/render.tsx";
import { TestWorkspacePanel } from "#tests-support/workspace-panel.tsx";
import { useCherryPick } from "#web/features/cherry-pick/cherry-pick-menu.tsx";
import { RepositoryScopeProvider } from "#web/platform/query/repository-scope.tsx";

type Start = RouteInput<typeof RepositoryOperationsApi.start>;

const short = (index: number) => historyOid(index).slice(0, 7);

async function fixture(
  commits: ReturnType<typeof history>,
  { staged = false } = {},
) {
  const start = vi.fn<(input: Start) => OperationStarted>(() => ({
    outcome: "Committed",
    operation: repositoryOperation(),
  }));
  const requests = fakeRequests(
    idleOperation,
    respond(RepositoryRefsApi.read, () =>
      repositoryRefs({ worktrees: [worktree(mainPath, "release")] }),
    ),
    respond(RepositoryChangesApi.read, () =>
      repositoryChanges({
        staged: staged ? [changedFile("src/staged.ts")] : [],
      }),
    ),
    respond(CommitInspectionApi.inspect, ({ parentOid }) =>
      commitInspection({
        files:
          parentOid === historyOid(1)
            ? [changedFile("src/retry.ts")]
            : [changedFile("src/a.ts"), changedFile("src/b.ts")],
      }),
    ),
    respond(RepositoryOperationsApi.start, (input) => start(input)),
  );
  const reader = historyReader({ commits, status: "ready" });
  const screen = await render(
    <TestWorkspacePanel>
      <RepositoryScopeProvider scope={repositoryScope()}>
        <div style={{ height: 520, width: 900 }}>
          <CherryPickGraph history={reader} />
        </div>
      </RepositoryScopeProvider>
    </TestWorkspacePanel>,
    { environment: { requests } },
  );
  const row = (index: number) =>
    screen
      .getByRole("grid")
      .getByRole("row", { name: new RegExp(`^Commit ${index},`) });
  return { screen, start, row, reader };
}

describe("cherry-pick from the graph menu", () => {
  it("counts the whole history when the menu opens before Select All finishes", async () => {
    const { screen, row, reader } = await fixture(history(2_500));
    await row(0).click();
    const grid = screen.getByRole("grid").element();
    grid.scrollTop = grid.scrollHeight;
    await expect.element(row(2_499)).toBeVisible();
    const release = Promise.withResolvers<void>();
    reader.hold = release.promise;
    await userEvent.keyboard("{Control>}a{/Control}{Shift>}{F10}{/Shift}");
    release.resolve();

    await expect
      .element(
        screen.getByRole("menuitem", { name: /^Cherry-pick 2500 commits/ }),
      )
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}{Control>}{Home}{/Control}");
    await expect.element(row(1)).toHaveAttribute("aria-selected", "true");
  });

  it("previews the selection oldest first and runs it in that order", async () => {
    const { screen, start, row } = await fixture(history(4));
    await row(0).click();
    await userEvent.keyboard("{Control>}");
    await row(2).click();
    await userEvent.keyboard("{/Control}");

    await row(0).click({ button: "right" });

    await screen
      .getByRole("menuitem", { name: "Cherry-pick 2 commits" })
      .click();
    await expect
      .element(screen.getByRole("list", { name: "Cherry-pick order" }))
      .toHaveTextContent(`1${short(2)}Commit 22${short(0)}Commit 0`);
    await screen.getByRole("menuitem", { name: "Commit", exact: true }).click();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedHead: commitId,
        operation: {
          _tag: "CherryPick",
          commits: [historyOid(2), historyOid(0)],
          mainline: null,
          result: "commit",
        },
      }),
    );
  });

  it("keeps a selection with several merges from running with one parent choice", async () => {
    const { screen, start, row } = await fixture(mergeHistory());
    await screen
      .getByRole("button", { name: /^Expand merge/ })
      .first()
      .click();
    await row(0).click();
    await userEvent.keyboard("{Control>}");
    await row(2).click();
    await userEvent.keyboard("{/Control}");

    await row(0).click({ button: "right" });

    await expect
      .element(screen.getByRole("menuitem", { name: /^Cherry-pick 2 commits/ }))
      .toMatchTextContent("Several merges");
    await expect
      .element(screen.getByRole("menuitem", { name: /^Cherry-pick 2 commits/ }))
      .toHaveAttribute("aria-disabled", "true");
    expect(start).not.toHaveBeenCalled();
  });

  it("disables the second parent when another selected commit has only one", async () => {
    const { screen, row } = await fixture(mergeHistory());
    await row(0).click();
    await userEvent.keyboard("{Control>}");
    await row(1).click();
    await userEvent.keyboard("{/Control}");
    await row(0).click({ button: "right" });

    await screen
      .getByRole("menuitem", { name: "Cherry-pick 2 commits" })
      .click();
    await screen.getByRole("menuitem", { name: "Commit", exact: true }).click();

    const second = screen.getByRole("menuitem", { name: /Commit 2/ });
    await expect.element(second).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(second)
      .toMatchTextContent("Only the merge has parent 2");
  });

  it("asks for the merge parent and keeps staging off while changes are staged", async () => {
    const { screen, start, row } = await fixture(mergeHistory(), {
      staged: true,
    });

    await row(0).click({ button: "right" });
    await screen
      .getByRole("menuitem", { name: "Cherry-pick", exact: true })
      .click();

    await expect
      .element(
        screen.getByRole("menuitem", { name: "Stage without committing" }),
      )
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("menuitem", { name: "Commit", exact: true }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: /Commit 1/ }))
      .toMatchTextContent("retry.ts");
    await screen.getByRole("menuitem", { name: /Commit 2/ }).click();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: {
          _tag: "CherryPick",
          commits: [historyOid(0)],
          mainline: 2,
          result: "commit",
        },
      }),
    );
  });
});

function CherryPickGraph({
  history,
}: {
  readonly history: FakeRepositoryHistory;
}) {
  const cherryPick = useCherryPick(history);
  return (
    <CommitGraphFixture
      reader={history}
      cherryPick={cherryPick}
      repositoryName="rebase-test"
      roots={[{ name: "main", oid: "0".repeat(40), type: "branch" }]}
    />
  );
}
