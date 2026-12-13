import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { CommitInspectionApi } from "#contracts/commit-inspection/commit-inspection.contract.ts";
import { RepositoryChangesApi } from "#contracts/repository-changes/repository-changes.contract.ts";
import {
  RepositoryOperationsApi,
  type StartOperation,
} from "#contracts/repository-operations/repository-operations.contract.ts";
import { RepositoryRefsApi } from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  fakeRequests,
  rejected,
  respond,
} from "#tests-support/fake-requests.ts";
import {
  commitInspection,
  mainPath,
  repositoryChanges,
  repositoryOperation,
  repositoryRefs,
  repositoryScope,
} from "#tests-support/fixtures.ts";
import {
  fakeRepositoryHistory,
  historyCommit,
  historyOid,
} from "#tests-support/history.ts";
import { render } from "#tests-support/render.tsx";
import { workspacePanelScope } from "#tests-support/workspace-panel.tsx";
import { RebasePanel } from "#web/features/rebase/rebase-panel.tsx";
import type { RebasePlanTarget } from "#web/features/rebase/rebase-plan.ts";
import { PanelFeatureContext } from "#web/features/workspace-panel/api.ts";
import { createWorkspacePanelStore } from "#web/features/workspace-panel/workspace-panel-store.ts";
import { RepositoryScopeProvider } from "#web/platform/query/repository-scope.tsx";
import { useStore } from "#web/platform/store/use-store.ts";

const main = historyOid(1);
const engine = historyOid(2);
const wip = historyOid(3);
const tests = historyOid(4);
const fixup = historyOid(5);

describe("interactive rebase tab", () => {
  it("edits the plan from the keyboard and starts the rebase with the squashed message", async () => {
    const f = await fixture();
    const plan = f.screen.getByRole("listbox", { name: "Plan" });
    await expect
      .element(plan.getByRole("option").first())
      .toMatchTextContent(/fixup.*fixup! Add tests/);
    await plan.getByRole("option", { name: /wip/ }).click();
    await userEvent.keyboard("s");
    await expect
      .element(f.screen.getByLabelText("Message body"))
      .toHaveValue("Engine body\n\nwip");
    await plan.getByRole("option", { name: /^pick\s*Add tests/ }).click();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    await plan.getByRole("option", { name: /wip/ }).click();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Control>}a{/Control}Add rules engine");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => f.started)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          expectedHead: fixup,
          operation: {
            _tag: "Rebase",
            onto: { ref: "main", commit: main },
            stash: false,
            plan: [
              {
                commit: engine,
                action: "pick",
                message: "Add rules engine\n\nEngine body\n\nwip",
              },
              { commit: wip, action: "squash", message: null },
              { commit: fixup, action: "fixup", message: null },
              { commit: tests, action: "pick", message: null },
            ],
          },
        }),
      );
    expect(f.closed).toHaveBeenCalled();
  });

  it("dismisses the menu before the untouched plan even if focus is still on the row", async () => {
    const f = await fixture();
    const row = f.screen.getByRole("option", { name: /wip/ });
    await expect.element(row).toBeVisible();
    const trigger = row.element();
    await row.click({ button: "right" });
    const menu = f.screen.getByRole("menu");
    await expect.element(menu).toBeVisible();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await expect.element(menu).not.toBeInTheDocument();
    expect(f.closed).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(f.closed).toHaveBeenCalledOnce();
  });

  it("keeps an edited plan open when Escape is pressed in the list", async () => {
    const f = await fixture();
    const row = f.screen.getByRole("option", { name: /wip/ });
    await row.click({ button: "right" });
    await f.screen.getByRole("menuitem", { name: /Drop/ }).click();
    await expect.element(f.screen.getByRole("listbox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(row).toMatchTextContent(/^drop/);
    expect(f.closed).not.toHaveBeenCalled();
  });

  it("restores edited rows and messages but only allows review when history changes", async () => {
    const key = crypto.randomUUID();
    const original = await fixture(repositoryOperation(), 0, key);
    await original.screen.getByRole("option", { name: /wip/ }).click();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}s");
    await original.screen.getByLabelText("Message subject").fill("Combined");
    await original.screen.getByLabelText("Message body").fill("Details");
    await original.screen.unmount();

    const restored = await fixture(repositoryOperation(), 0, key);
    const options = restored.screen.getByRole("option");
    await expect.element(options.nth(1)).toMatchTextContent(/squash.*wip/);
    await options.nth(1).click();
    await expect
      .element(restored.screen.getByLabelText("Message subject"))
      .toHaveValue("Combined");
    await expect
      .element(restored.screen.getByLabelText("Message body"))
      .toHaveValue("Details");
    await expect
      .element(restored.screen.getByRole("button", { name: "Start rebase" }))
      .toBeEnabled();
    await restored.screen.unmount();

    const stale = await fixture(repositoryOperation(), 1, key);
    await expect
      .element(stale.screen.getByRole("alert"))
      .toMatchTextContent(/HEAD changed/);
    await stale.screen.getByRole("option", { name: /Combined/ }).click();
    await userEvent.keyboard("d{Control>}{Enter}{/Control}");
    await expect
      .element(stale.screen.getByLabelText("Message body"))
      .toHaveAttribute("readonly");
    await expect
      .element(stale.screen.getByRole("button", { name: "Start rebase" }))
      .toBeDisabled();
    expect(stale.started).not.toHaveBeenCalled();
  });

  it("keeps the submitted plan and messages read-only until Git responds", async () => {
    const f = await fixture();
    const finished = Promise.withResolvers<void>();
    f.started.mockReturnValue(finished.promise);
    const row = f.screen.getByRole("option", { name: /Add engine/ });
    await row.click();
    await userEvent.keyboard("r");
    const subject = f.screen.getByLabelText("Message subject");
    const body = f.screen.getByLabelText("Message body");
    await subject.fill("Submitted");
    await body.fill("Details");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    try {
      await expect.element(f.screen.getByText("Rebasing…")).toBeVisible();
      await expect.element(subject).toHaveAttribute("readonly");
      await expect.element(body).toHaveAttribute("readonly");
      await expect
        .element(f.screen.getByRole("button", { name: "Cancel" }))
        .not.toBeInTheDocument();
      const submitted = f.screen.getByRole("option", { name: /Submitted/ });
      await submitted.click();
      await userEvent.keyboard("d{Escape}{Control>}{Enter}{/Control}");
      await expect.element(submitted).toMatchTextContent(/^reword/);
      await expect.element(subject).toHaveValue("Submitted");
      await expect.element(body).toHaveValue("Details");
      expect(f.started).toHaveBeenCalledOnce();
      expect(f.closed).not.toHaveBeenCalled();
    } finally {
      finished.resolve();
    }
    await expect.poll(() => f.closed).toHaveBeenCalledOnce();
  });

  it("reveals the active commit before keyboard shortcuts act on it", async () => {
    const f = await fixture(repositoryOperation(), 32);
    const plan = f.screen.getByRole("listbox", { name: "Plan" });
    const first = plan.getByRole("option").first();
    const last = plan.getByRole("option", { name: /Add engine/ });
    await first.click();
    await expect.element(last).not.toBeInViewport();
    await userEvent.keyboard("{End}");
    await expect.element(last).toHaveAttribute("aria-selected", "true");
    await expect.element(last).toBeInViewport({ ratio: 1 });
    await userEvent.keyboard("{ArrowUp}");
    const previous = plan.getByRole("option", { name: /wip/ });
    await expect.element(previous).toHaveAttribute("aria-selected", "true");
    await expect.element(previous).toBeInViewport({ ratio: 1 });
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}d");
    await expect.element(previous).toMatchTextContent(/^drop/);
    await expect.element(previous).toBeInViewport({ ratio: 1 });
    await expect
      .element(plan)
      .toHaveAttribute("aria-activedescendant", previous.element().id);
    await userEvent.keyboard("{Home}");
    await expect.element(first).toHaveAttribute("aria-selected", "true");
    await expect.element(first).toBeInViewport({ ratio: 1 });
  });

  it("refuses to start a squash with nothing older to fold into", async () => {
    const f = await fixture();
    await f.screen
      .getByRole("listbox", { name: "Plan" })
      .getByRole("option", { name: /Add engine/ })
      .click({ button: "right" });
    await f.screen.getByRole("menuitem", { name: /Squash/ }).click();
    await expect
      .element(f.screen.getByRole("alert"))
      .toHaveTextContent("Nothing older to squash into.");
    await expect
      .element(f.screen.getByRole("button", { name: "Start rebase" }))
      .toBeDisabled();
  });

  it("shows a failed start as a toast and keeps the plan open", async () => {
    const f = await fixture();
    f.started.mockImplementation(() => {
      throw rejected({
        _tag: "OperationFailed",
        reason: "GitRejected",
        detail: "Git refused the rebase.",
      });
    });
    await f.screen.getByRole("button", { name: "Start rebase" }).click();
    await expect
      .element(page.getByText("Git refused the rebase."))
      .toBeVisible();
    await expect
      .element(f.screen.getByRole("region", { name: "Rebase plan" }))
      .toBeVisible();
    expect(f.closed).not.toHaveBeenCalled();
  });

  it("shows where a running plan stopped under the operation controls", async () => {
    const f = await fixture(
      repositoryOperation({
        kind: "rebase",
        phase: "edit",
        revision: "a".repeat(64),
        branch: "topic",
        actions: [{ action: "continue", enabled: true, reason: null }],
        steps: [
          { commit: engine, action: "pick", subject: "Add engine", done: true },
          { commit: wip, action: "edit", subject: "wip", done: true },
          { commit: tests, action: "pick", subject: "Add tests", done: false },
        ],
      }),
    );
    await expect
      .element(f.screen.getByRole("button", { name: "Continue rebase" }))
      .toBeVisible();
    await expect
      .element(f.screen.getByRole("listitem").nth(1))
      .toHaveAttribute("aria-current", "step");
    await expect
      .element(f.screen.getByRole("listitem").nth(1))
      .toMatchTextContent(/edit.*wip/);
  });
  it("keeps another operation's controls in reach while the plan waits", async () => {
    const f = await fixture(
      repositoryOperation({
        kind: "merge",
        phase: "conflicts",
        revision: "b".repeat(64),
        branch: "topic",
        unresolvedPaths: ["engine.ts"],
        actions: [
          { action: "continue", enabled: false, reason: "Resolve 1 file." },
          { action: "abort", enabled: true, reason: null },
        ],
      }),
    );
    await expect
      .element(f.screen.getByRole("button", { name: "Continue merge" }))
      .toBeVisible();
    await expect.element(f.screen.getByText("Merge in progress")).toBeVisible();
  });
});

async function fixture(
  operation = repositoryOperation(),
  extraCommits = 0,
  key = crypto.randomUUID(),
) {
  const head = historyOid(5 + extraCommits);
  const started = vi.fn<(command: StartOperation) => void | Promise<void>>();
  const closed = vi.fn();
  const history = fakeRepositoryHistory({
    commits: [
      ...Array.from({ length: extraCommits }, (_, offset) => {
        const index = extraCommits - offset;
        return historyCommit(
          historyOid(5 + index),
          [historyOid(4 + index)],
          5 + index,
          `Extra commit ${index}`,
        );
      }),
      historyCommit(fixup, [tests], 5, "fixup! Add tests"),
      historyCommit(tests, [wip], 4, "Add tests"),
      historyCommit(wip, [engine], 3, "wip"),
      historyCommit(engine, [main], 2, "Add engine"),
      historyCommit(main, [], 1, "Base"),
    ],
  });
  const messages: Record<string, string> = {
    [engine]: "Add engine\n\nEngine body\n",
    [wip]: "wip\n",
  };
  const requests = fakeRequests(
    respond(RepositoryOperationsApi.read, async () => operation),
    respond(RepositoryRefsApi.read, async () =>
      repositoryRefs({
        branches: [
          { name: "topic", target: head, worktreePath: mainPath },
          { name: "main", target: main },
        ],
        worktrees: [
          {
            head: { branch: "topic", commit: head },
            main: true,
            path: mainPath,
          },
        ],
      }),
    ),
    respond(RepositoryChangesApi.read, async () => repositoryChanges()),
    respond(CommitInspectionApi.inspect, async ({ oid }) =>
      commitInspection({ oid, message: messages[oid] ?? "Commit" }),
    ),
    respond(RepositoryOperationsApi.start, async (command) => {
      await started(command);
      return {
        outcome: "Rebased" as const,
        operation: repositoryOperation(),
      };
    }),
  );
  const target: RebasePlanTarget = { ref: "main", commit: main, from: false };
  const store = createWorkspacePanelStore(key);
  if (!store.getSnapshot().tabs.length)
    store.dispatch({ type: "open", kind: "rebase", input: target });
  const scope = workspacePanelScope();
  function Panel() {
    const state = useStore(store);
    return (
      <PanelFeatureContext.Provider
        value={{
          scope,
          environment: undefined,
          active: true,
          input: state.inputs?.rebase,
          expanded: false,
          expand: () => {},
          dispatch: store.dispatch,
        }}
      >
        <div style={{ height: 520, width: 440 }}>
          <RebasePanel history={history} onClose={closed} />
        </div>
      </PanelFeatureContext.Provider>
    );
  }
  const screen = await render(
    <RepositoryScopeProvider scope={repositoryScope()}>
      <Panel />
    </RepositoryScopeProvider>,
    { environment: { requests } },
  );
  return { screen, started, closed };
}
