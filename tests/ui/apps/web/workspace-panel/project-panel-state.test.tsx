import { beforeEach, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import {
  TestWorkspacePanel,
  workspacePanelScope,
} from "#tests-support/workspace-panel.tsx";
import { WorkspacePanel } from "#web/features/workspace-panel/workspace-panel.tsx";
import { useWorkspacePanel } from "#web/features/workspace-panel/workspace-panel-provider.tsx";

beforeEach(() => localStorage.clear());

it("restores all open panel tabs after leaving a project and collapsing its panel", async () => {
  const tree = (project: string) => (
    <div style={{ width: 1000, height: 600 }}>
      <TestWorkspacePanel
        key={project}
        scope={workspacePanelScope({ repositoryId: project })}
      >
        <WorkspacePanel.Controls />
        <WorkspacePanel.Group>
          <WorkspacePanel.Sidebar />
          <WorkspacePanel.Main>{() => <Inspect />}</WorkspacePanel.Main>
          <WorkspacePanel.Pane />
        </WorkspacePanel.Group>
      </TestWorkspacePanel>
    </div>
  );
  const view = await render(tree("project-a"));
  await page.getByRole("button", { name: "Show side panel" }).click();
  await page
    .getByRole("button", { name: "Diffs Review and commit working changes" })
    .click();
  await page.getByRole("button", { name: "Restore side panel" }).click();
  await page.getByRole("button", { name: "Inspect" }).click();
  await page.getByRole("tab", { name: "Diffs" }).click();
  await expect
    .element(page.getByRole("tab", { name: "Diffs" }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Hide side panel" }).click();

  await view.rerender(tree("project-b"));
  await page.getByRole("button", { name: "Show side panel" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Open a tab" }))
    .toBeVisible();

  await view.rerender(tree("project-a"));
  await expect
    .element(page.getByRole("complementary", { name: "Side panel" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Show side panel" }).click();
  await expect
    .element(page.getByRole("tab", { name: "Diffs" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(page.getByRole("tab", { name: "Commit", exact: true }))
    .toBeVisible();
  await page.getByRole("button", { name: "Close Diffs tab" }).click();
  await view.rerender(tree("project-b"));
  await view.rerender(tree("project-a"));
  await expect
    .element(page.getByRole("tab", { name: "Diffs" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("tab", { name: "Commit", exact: true }))
    .toHaveAttribute("aria-selected", "true");
});

function Inspect() {
  const panel = useWorkspacePanel();
  return (
    <button
      type="button"
      onClick={() => panel.dispatch({ type: "open", kind: "commit" })}
    >
      Inspect
    </button>
  );
}
