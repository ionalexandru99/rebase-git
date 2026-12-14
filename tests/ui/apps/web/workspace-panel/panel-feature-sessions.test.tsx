import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  type CommitInspection,
  CommitInspectionApi,
} from "#contracts/commit-inspection/commit-inspection.contract.ts";
import { RepositoryChangesApi } from "#contracts/repository-changes/repository-changes.contract.ts";
import { fakeRequests, respond } from "#tests-support/fake-requests.ts";
import {
  changeDiff,
  changedFile,
  repositoryChanges,
} from "#tests-support/fixtures.ts";
import { render } from "#tests-support/render.tsx";
import { WorkspacePanel } from "#web/features/workspace-panel/workspace-panel.tsx";
import { useWorkspacePanel } from "#web/features/workspace-panel/workspace-panel-provider.tsx";

const oid = "a".repeat(40);
const parentOid = "b".repeat(40);
const changes = repositoryChanges({
  head: oid,
  message: "Previous message",
  unstaged: [changedFile("first.bin"), changedFile("second.bin")],
});

function inspection(inspected: string): CommitInspection {
  const author = {
    name: "Alex",
    email: "alex@example.test",
    date: "2026-09-15T10:00:00Z",
  };
  return {
    oid: inspected,
    parentOid,
    parents: [parentOid],
    message: "Inspected commit\n\nRetained body",
    author,
    committer: author,
    files: [changedFile("first.bin"), changedFile("second.bin")],
    truncated: false,
  };
}

async function fixture(linkedWorktree = false) {
  localStorage.clear();
  const projectA = crypto.randomUUID();
  const projectB = crypto.randomUUID();
  const reads: string[] = [];
  const diffs: string[] = [];
  const inspections: string[] = [];
  const cancelled: string[] = [];
  let requestCount = 0;
  let holdReads = false;
  let holdInspections = false;
  const held = (key: string, signal: AbortSignal | undefined) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () => {
        cancelled.push(key);
        reject(signal.reason);
      });
    });
  const binaryDiff = (path: string) => changeDiff(path, { afterBytes: 20 });
  const requests = fakeRequests(
    respond(RepositoryChangesApi.read, (scope, { signal }) => {
      requestCount++;
      reads.push(scope.repositoryId);
      return holdReads ? held(scope.repositoryId, signal) : changes;
    }),
    respond(RepositoryChangesApi.diff, (scope) => {
      requestCount++;
      diffs.push(`${RepositoryChangesApi.diff._tag}:${scope.path}`);
      return binaryDiff(scope.path);
    }),
    respond(CommitInspectionApi.inspect, (scope, { signal }) => {
      requestCount++;
      inspections.push(scope.oid);
      return holdInspections ? held(scope.oid, signal) : inspection(scope.oid);
    }),
    respond(CommitInspectionApi.inspectDiff, (scope) => {
      requestCount++;
      diffs.push(`${CommitInspectionApi.inspectDiff._tag}:${scope.path}`);
      return binaryDiff(scope.path);
    }),
  );
  const tree = (
    project: string,
    repositoryIds: readonly string[] = [projectA, projectB],
    connected = true,
    environmentId = "environment",
  ) => (
    <div data-testid="workspace-frame" style={{ width: 1200, height: 700 }}>
      <WorkspacePanel.Sessions
        environment={{
          environmentId,
          connected,
          writable: connected,
        }}
        repositoryIds={repositoryIds}
      >
        <WorkspacePanel.Provider
          key={project}
          scope={{
            environmentId: "environment",
            logicalRepositoryId: linkedWorktree ? "shared-logical" : project,
            repositoryId: project,
            worktreePath: linkedWorktree
              ? "/repos/linked"
              : `/repos/${project}`,
          }}
        >
          <WorkspacePanel.Controls />
          <WorkspacePanel.Group>
            <WorkspacePanel.Sidebar />
            <WorkspacePanel.Main>{() => <Inspect />}</WorkspacePanel.Main>
            <WorkspacePanel.Pane />
          </WorkspacePanel.Group>
        </WorkspacePanel.Provider>
      </WorkspacePanel.Sessions>
    </div>
  );
  const view = await render(tree(projectA), { environment: { requests } });
  return {
    view,
    reads,
    diffs,
    inspections,
    cancelled,
    requestCount: () => requestCount,
    projectA,
    projectB,
    show: (project: string, repositoryIds?: string[], connected?: boolean) =>
      view.rerender(tree(project, repositoryIds, connected)),
    showEnvironment: (environmentId: string) =>
      view.rerender(tree(projectA, undefined, true, environmentId)),
    holdReads: () => {
      holdReads = true;
    },
    holdInspections: () => {
      holdInspections = true;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function watchWorkers() {
  const workers = { started: 0, terminated: 0 };
  const BrowserWorker = globalThis.Worker;
  vi.stubGlobal(
    "Worker",
    class extends BrowserWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workers.started++;
      }

      override terminate() {
        workers.terminated++;
        super.terminate();
      }
    },
  );
  return workers;
}

function Inspect() {
  const panel = useWorkspacePanel();
  return (
    <button
      type="button"
      onClick={() =>
        panel.dispatch({ type: "open", kind: "commit", input: oid })
      }
    >
      Inspect commit
    </button>
  );
}

async function openChanges() {
  await page.getByRole("button", { name: "Show side panel" }).click();
  await page
    .getByRole("button", { name: "Changes Review and commit working changes" })
    .click();
  await expect
    .element(page.getByRole("button", { name: "Stage first.bin", exact: true }))
    .toBeEnabled();
}

it("keeps the active diff, files and commit draft usable as the workspace narrows", async () => {
  await fixture();
  await openChanges();
  const workspace = page.getByTestId("workspace-frame").element();
  const diff = page.getByRole("region", { name: "File diff" });
  const file = page.getByRole("button", {
    name: "Unstaged second.bin",
    exact: true,
  });
  const filter = page.getByRole("textbox", { name: "Filter changed files" });
  const subject = page.getByRole("textbox", { name: "Commit subject" });
  const commit = page.getByRole("button", { name: "Commit all 2 files" });
  workspace.style.width = "944px";
  await expect.poll(() => diff.element().clientWidth).toBeGreaterThan(350);
  await file.click();
  await filter.fill("second");
  await subject.fill("Keep my changes");
  workspace.style.width = "704px";
  workspace.style.height = "620px";
  await page.getByRole("radio", { name: "Files", exact: true }).click();
  await expect.element(file).toHaveAttribute("aria-current", "true");
  await expect.element(filter).toHaveValue("second");
  await page.getByRole("radio", { name: "Diff", exact: true }).click();
  await expect.element(diff).toBeVisible();
  await expect.element(subject).toHaveValue("Keep my changes");
  expect(commit.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    workspace.getBoundingClientRect().bottom,
  );
  workspace.style.width = "1200px";
  await expect
    .element(page.getByRole("button", { name: "Inspect commit" }))
    .toBeVisible();
  await expect.element(file).toHaveAttribute("aria-current", "true");
});

it("retains actual working-change selection, filter, draft and amend state across hide, project changes and reconnect", async () => {
  const f = await fixture();
  await openChanges();
  await page
    .getByRole("button", { name: "Unstaged second.bin", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Filter changed files" })
    .fill("second");
  await page.getByRole("checkbox", { name: "Amend last commit" }).click();
  await expect
    .element(page.getByRole("checkbox", { name: "Amend last commit" }))
    .toBeChecked();
  await page
    .getByRole("textbox", { name: "Commit subject" })
    .fill("Retain my amendment");
  await page.getByRole("button", { name: "Hide side panel" }).click();
  await page.getByRole("button", { name: "Show side panel" }).click();
  await f.show(f.projectB);
  await openChanges();
  await expect
    .element(page.getByRole("textbox", { name: "Filter changed files" }))
    .toHaveValue("");
  await f.show(f.projectA);
  await f.show(f.projectA, undefined, false);
  await f.show(f.projectA);
  await expect
    .element(page.getByRole("textbox", { name: "Filter changed files" }))
    .toHaveValue("second");
  await expect
    .element(page.getByRole("checkbox", { name: "Amend last commit" }))
    .toBeChecked();
  await expect
    .element(page.getByRole("textbox", { name: "Commit subject" }))
    .toHaveValue("Retain my amendment");
  await expect
    .element(
      page.getByRole("button", { name: "Unstaged second.bin", exact: true }),
    )
    .toHaveAttribute("aria-current", "true");
});

it("retains an inspected commit and file while another tab and another project are active", async () => {
  const f = await fixture();
  await openChanges();
  await page.getByRole("button", { name: "Inspect commit" }).click();
  await page.getByRole("button", { name: "second.bin", exact: true }).click();
  await expect
    .poll(() => f.diffs.at(-1))
    .toBe(`${CommitInspectionApi.inspectDiff._tag}:second.bin`);
  const count = f.inspections.length;
  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  await page.getByRole("tab", { name: "Commit details", exact: true }).click();
  await page.getByRole("button", { name: "Hide side panel" }).click();
  await f.show(f.projectB);
  await f.show(f.projectA);
  await page.getByRole("button", { name: "Show side panel" }).click();
  await expect
    .element(page.getByRole("button", { name: "second.bin", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  expect(f.inspections).toHaveLength(count);
});

it("interrupts reads when a project deactivates and releases its feature sessions when closed", async () => {
  const f = await fixture();
  await openChanges();
  f.holdReads();
  const readsBefore = f.reads.length;
  await page.getByRole("button", { name: "Hide side panel" }).click();
  await page.getByRole("button", { name: "Show side panel" }).click();
  await expect.poll(() => f.reads.length).toBeGreaterThan(readsBefore);
  await f.show(f.projectB);
  await expect.poll(() => f.cancelled.includes(f.projectA)).toBe(true);
  await f.show(f.projectB, [f.projectB]);
  await f.show(f.projectA);
  await expect
    .element(page.getByRole("textbox", { name: "Filter changed files" }))
    .toHaveValue("");
  f.holdInspections();
  await page.getByRole("button", { name: "Inspect commit" }).click();
  await expect.poll(() => f.inspections.length).toBe(1);
  await page.getByRole("button", { name: "Close Commit details tab" }).click();
  await expect.poll(() => f.cancelled.includes(oid)).toBe(true);
});

it("keeps linked-worktree catalog projects independent when their other owner closes", async () => {
  const f = await fixture(true);
  await openChanges();
  await page
    .getByRole("textbox", { name: "Filter changed files" })
    .fill("first");
  await f.show(f.projectB);
  await openChanges();
  await page
    .getByRole("button", { name: "Unstaged second.bin", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Filter changed files" })
    .fill("second");
  await f.show(f.projectB, [f.projectB]);
  await expect
    .element(page.getByRole("textbox", { name: "Filter changed files" }))
    .toHaveValue("second");
  await page.getByRole("button", { name: "Hide side panel" }).click();
  await page.getByRole("button", { name: "Show side panel" }).click();
  await expect.poll(() => f.reads.at(-1)).toBe(f.projectB);
  await expect
    .element(
      page.getByRole("button", { name: "Unstaged second.bin", exact: true }),
    )
    .toHaveAttribute("aria-current", "true");
});

it("pauses retained sessions while a different environment is current", async () => {
  const f = await fixture();
  await page.getByRole("button", { name: "Inspect commit" }).click();
  await page.getByRole("button", { name: "second.bin", exact: true }).click();
  await expect
    .poll(() => f.diffs.at(-1))
    .toBe(`${CommitInspectionApi.inspectDiff._tag}:second.bin`);
  const requests = f.requestCount();
  await f.showEnvironment("other-environment");
  await expect
    .element(page.getByText("Reconnect to inspect commits."))
    .toBeVisible();
  await f.showEnvironment("environment");
  await expect
    .element(page.getByRole("button", { name: "second.bin", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  expect(f.requestCount()).toBe(requests);
});

it("starts the diff highlighting workers when a diff panel opens and keeps them across projects", async () => {
  const workers = watchWorkers();
  const f = await fixture();
  expect(workers.started).toBe(0);
  await openChanges();
  await expect.poll(() => workers.started).toBe(2);
  await page.getByRole("button", { name: "Inspect commit" }).click();
  await expect
    .element(page.getByRole("tab", { name: "Commit details", exact: true }))
    .toBeVisible();
  await f.show(f.projectB);
  await openChanges();
  await f.show(f.projectA);
  await expect
    .element(page.getByRole("tab", { name: "Commit details", exact: true }))
    .toBeVisible();
  expect(workers).toEqual({ started: 2, terminated: 0 });
});
