import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  type EnvironmentDirectory,
  EnvironmentFilesystemApi,
} from "#contracts/environment-filesystem/environment-filesystem.contract.ts";
import {
  RepositoryCatalogApi,
  type RepositoryCatalogEntry,
} from "#contracts/repository-catalog/repository-catalog.contract.ts";
import type { RepositoryCommit } from "#contracts/repository-history/repository-history.contract.ts";
import { RepositoryRefsApi } from "#contracts/repository-refs/repository-refs.contract.ts";
import {
  fakeRequests,
  idleOperation,
  noSubscriptions,
  rejected,
  respond,
  unanswered,
} from "#tests-support/fake-requests.ts";
import {
  catalogEntry,
  repositoryRefs,
  repositoryScope,
} from "#tests-support/fixtures.ts";
import { storeHistory } from "#tests-support/history.ts";
import { render } from "#tests-support/render.tsx";
import type {
  LocalEnvironmentSession,
  LocalEnvironmentSessionState,
} from "#web/app/environment/local-environment-session.ts";
import { ApplicationShell } from "#web/app/shell/application-shell.tsx";
import { RepositoryWorkspace } from "#web/app/workspace/repository-workspace.tsx";
import { WorkspacePanel } from "#web/features/workspace-panel/workspace-panel.tsx";
import { RepositoryScopeProvider } from "#web/platform/query/repository-scope.tsx";

describe("application shell", () => {
  beforeEach(() => localStorage.clear());

  it("opens repository settings from the list without opening its graph", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    await page
      .getByRole("button", { name: "Repository settings for rebase-test" })
      .first()
      .click();
    await expect
      .element(page.getByRole("main", { name: "Repository settings" }))
      .toBeVisible();
    expect(connected.recordOpened).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("combobox", { name: "History ordering" }))
      .toBeVisible();
    await page
      .getByRole("button", { name: "Open project", exact: true })
      .click();
    await expect
      .element(page.getByRole("main", { name: "Open project" }))
      .toBeVisible();
  });

  it("returns to the same graph selection from repository settings and applies saved ordering", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    await page
      .getByRole("main", { name: "Open project" })
      .getByRole("option")
      .first()
      .click();
    const graph = page.getByRole("grid", { name: "Commit history" });
    const commit = graph.getByRole("row", { name: /^cached commit,/ });
    await expect.element(commit).toBeVisible();
    await commit.click();
    const graphElement = graph.element();
    await page
      .getByRole("navigation", { name: "Projects" })
      .getByRole("button", { name: "Repository settings for rebase-test" })
      .click();
    await expect
      .element(page.getByRole("main", { name: "Repository settings" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("navigation", { name: "Branches" }))
      .not.toBeInTheDocument();
    await page
      .getByRole("combobox", { name: "History ordering" })
      .selectOptions("chronological");
    await page
      .getByRole("button", { name: "Open rebase-test", exact: true })
      .click();
    await expect.element(commit).toBeVisible();
    expect(graph.element()).toBe(graphElement);
    await expect.element(commit).toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("navigation", { name: "Branches" }))
      .toBeVisible();
    await page
      .getByRole("button", { name: "Repository settings for rebase-test" })
      .click();
    await expect
      .element(page.getByRole("combobox", { name: "History ordering" }))
      .toHaveValue("chronological");
  });

  it("opens the repository chosen in the folder picker", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    const picker = await chooseFolder("repo");
    await expect.element(picker).not.toBeInTheDocument();
    await expect
      .element(
        page
          .getByRole("grid", { name: "Commit history" })
          .getByRole("row", { name: /^cached commit,/ }),
      )
      .toBeVisible();
  });

  it("opens a newly remembered repository even when later catalog reads fail", async () => {
    const connected = await connectedSession();
    connected.catalogReads
      .mockReturnValueOnce({ repositories: [] })
      .mockImplementation(() => {
        throw unanswered;
      });
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    await chooseFolder("repo");
    await expect
      .element(
        page
          .getByRole("grid", { name: "Commit history" })
          .getByRole("row", { name: /^cached commit,/ }),
      )
      .toBeVisible();
    await expect
      .element(
        page
          .getByRole("navigation", { name: "Projects" })
          .getByRole("button", { name: "Repository settings for rebase-test" }),
      )
      .toBeVisible();
  });

  it("explains why a chosen folder cannot be opened", async () => {
    const connected = await connectedSession(() => {
      throw rejected({
        _tag: "RepositoryPathRejected",
        reason: "NotRepository",
      });
    });
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    const picker = await chooseFolder("repo");
    await expect
      .element(picker.getByText("This folder is not a Git repository."))
      .toBeVisible();
  });

  it("renders the empty project shell and focuses repository search", async () => {
    await renderShell();

    await expect
      .element(page.getByRole("region", { name: "Rebase application" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("navigation", { name: "Projects" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Projects" }))
      .toBeInTheDocument();
    await expect.element(page.getByText("Pairing required")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Open the pairing URL printed by the local Rebase process.",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("main", { name: "Open project" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("searchbox", { name: "Search repositories" }))
      .toHaveFocus();
    await expect
      .element(page.getByRole("button", { name: "Browse files" }))
      .toBeDisabled();
  });

  it.each(["ExpiredPairing", "PairingAlreadyUsed", "InvalidPairing"] as const)(
    "offers a fresh link for %s",
    async (failure) => {
      await renderShell({
        _tag: "AuthorizationFailed",
        failure: {
          _tag: "EnvironmentAccessDenied",
          failure: { _tag: failure },
        },
      });

      await expect
        .element(page.getByRole("main").getByRole("status"))
        .toHaveTextContent(
          "Run “rebase open” for a new pairing link. It reuses the local server or starts one if needed.",
        );
    },
  );

  it("hides remembered repositories when the device must pair again", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    const repositories = page
      .getByRole("main", { name: "Open project" })
      .getByRole("option");
    await expect.element(repositories.first()).toBeVisible();

    connected.requirePairing();

    await expect
      .element(page.getByText("Pairing required"))
      .toBeInTheDocument();
    expect(repositories.elements()).toHaveLength(0);
  });

  it("opens the project launcher from expanded and collapsed sidebars", async () => {
    await renderShell();

    const repositorySearch = page.getByRole("searchbox", {
      name: "Search repositories",
    });
    const projectFilter = page.getByRole("textbox", {
      name: "Filter projects",
    });
    await projectFilter.fill("rebase");
    await page.getByRole("button", { name: "Open project" }).click();
    await expect.element(repositorySearch).toHaveFocus();

    await page
      .getByRole("button", { name: "Collapse Projects sidebar" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Projects" }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Open project" }).click();
    await expect.element(repositorySearch).toHaveFocus();

    await page.getByRole("button", { name: "Expand Projects sidebar" }).click();
    await expect.element(projectFilter).toHaveValue("rebase");
  });

  it("resizes the branches sidebar within its configured bounds", async () => {
    await renderRepositoryWorkspace();
    const branches = page.getByRole("navigation", { name: "Branches" });
    const handle = page.getByRole("separator", {
      name: "Resize branches sidebar",
    });
    const width = () => branches.element().getBoundingClientRect().width;
    const initialWidth = width();

    await handle.click();
    await expect.element(handle).toHaveFocus();
    await userEvent.keyboard("{ArrowRight>30}");

    const maximumWidth = width();
    expect(maximumWidth).toBeGreaterThan(initialWidth);
    expect(maximumWidth).toBeGreaterThanOrEqual(415);
    expect(maximumWidth).toBeLessThanOrEqual(417);

    await userEvent.keyboard("{ArrowLeft>60}");

    const minimumWidth = width();
    expect(minimumWidth).toBeLessThan(initialWidth);
    expect(minimumWidth).toBeGreaterThanOrEqual(191);
    expect(minimumWidth).toBeLessThanOrEqual(193);
  });

  it("keeps cached commit rows visible while reconnecting", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="0.0.2-test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    await page
      .getByRole("main", { name: "Open project" })
      .getByRole("option")
      .filter({ hasText: "rebase-test" })
      .first()
      .click();
    const commit = page
      .getByRole("grid", { name: "Commit history" })
      .getByRole("row", { name: /^cached commit,/ });
    await expect.element(commit).toBeVisible();

    connected.disconnect();

    await expect.element(commit).toBeVisible();
    await commit.click();
    await expect.element(commit).toHaveAttribute("aria-selected", "true");
    const settings = page.getByRole("button", {
      name: "Repository settings for rebase-test",
    });
    await settings.click();
    await expect
      .element(page.getByRole("heading", { name: "Repository settings" }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(settings).toHaveFocus();
    await expect.element(commit).toBeVisible();
    await expect.element(commit).toHaveAttribute("aria-selected", "true");
    await page
      .getByRole("button", { name: "Open project", exact: true })
      .click();
    await page.getByRole("button", { name: "Open rebase-test" }).click();
    await expect.element(commit).toBeVisible();
    expect(connected.recordOpened).toHaveBeenCalledTimes(1);
  });

  it("filters open projects by name only while the sidebar is expanded", async () => {
    const connected = await connectedSession();
    await render(
      <ApplicationShell
        desktopUpdates={undefined}
        productVersion="test"
        repositoryFilesystem={undefined}
        session={connected.session}
      />,
    );
    await page
      .getByRole("main", { name: "Open project" })
      .getByRole("option")
      .filter({ hasText: "rebase-test" })
      .first()
      .click();
    const sidebarProject = page.getByRole("button", {
      name: "Open rebase-test",
    });
    const filter = page.getByRole("textbox", { name: "Filter projects" });

    await filter.fill("payments");
    await expect.element(sidebarProject).not.toBeInTheDocument();

    await page
      .getByRole("button", { name: "Collapse Projects sidebar" })
      .click();
    await expect
      .element(page.getByRole("button", { name: "rebase-test", exact: true }))
      .toBeVisible();

    await page.getByRole("button", { name: "Expand Projects sidebar" }).click();
    await expect.element(filter).toHaveValue("payments");
    await expect.element(sidebarProject).not.toBeInTheDocument();

    await filter.fill(" REBASE ");
    await expect.element(sidebarProject).toBeVisible();
  });
});

async function chooseFolder(name: string) {
  await page.getByRole("button", { name: "Browse files" }).click();
  const picker = page.getByRole("dialog", { name: "Choose repository" });
  await picker
    .getByRole("button", { name: new RegExp(`^${name} Repository`) })
    .click();
  await picker
    .getByRole("button", { name: `Open ${name}`, exact: true })
    .click();
  return picker;
}

async function renderShell(
  state: LocalEnvironmentSessionState = { _tag: "PairingRequired" },
) {
  return render(
    <ApplicationShell
      desktopUpdates={undefined}
      productVersion="0.0.2-test"
      repositoryFilesystem={undefined}
      session={staticSession(state)}
    />,
  );
}

async function renderRepositoryWorkspace() {
  return render(
    <div style={{ height: 720, width: 1280 }}>
      <RepositoryScopeProvider scope={repositoryScope()}>
        <WorkspacePanel.Sessions>
          <RepositoryWorkspace />
        </WorkspacePanel.Sessions>
      </RepositoryScopeProvider>
    </div>,
  );
}

function staticSession(
  sessionState: LocalEnvironmentSessionState,
): LocalEnvironmentSession {
  const unsubscribe = () => undefined;
  return {
    getSnapshot: () => sessionState,
    start: () => undefined,
    stop: () => undefined,
    subscribe: () => unsubscribe,
  };
}

async function connectedSession(
  remember: (repository: RepositoryCatalogEntry) => RepositoryCatalogEntry = (
    repository,
  ) => repository,
) {
  const environmentId = "00000000-0000-4000-8000-000000000020";
  const repositoryId = "00000000-0000-4000-8000-000000000021";
  const oid = "c".repeat(40);
  const commit: RepositoryCommit = {
    author: identity(),
    committer: identity(),
    oid,
    parents: [],
    subject: "cached commit",
  };
  const root = { name: "main", oid, type: "branch" as const };
  const repository = catalogEntry({ id: repositoryId, name: "rebase-test" });
  const recordOpened = vi.fn(() => repository);
  const home: EnvironmentDirectory = {
    path: "/",
    breadcrumbs: [{ name: "/", path: "/" }],
    entries: [
      { kind: "Repository", name: "repo", path: "/repo", type: "directory" },
    ],
    repository: false,
    truncated: false,
  };
  const refs = repositoryRefs({
    branches: [{ name: "main", target: oid, worktreePath: "/repo" }],
    repositoryId,
    worktrees: [
      { head: { branch: "main", commit: oid }, main: true, path: "/repo" },
    ],
  });
  const catalogReads = vi.fn(() => ({ repositories: [repository] }));
  const requests = fakeRequests(
    idleOperation,
    respond(RepositoryCatalogApi.list, catalogReads),
    respond(RepositoryCatalogApi.recordOpened, recordOpened),
    respond(EnvironmentFilesystemApi.listDirectory, () => home),
    respond(RepositoryCatalogApi.remember, () => remember(repository)),
    respond(RepositoryRefsApi.read, async () => refs),
  );
  const listeners = new Set<() => void>();
  let state: ReturnType<LocalEnvironmentSession["getSnapshot"]> = {
    _tag: "Connected",
    environmentId,
    requests,
    subscribe: noSubscriptions,
  };
  await storeHistory(environmentId, repositoryId, [commit], [root]);
  const session: LocalEnvironmentSession = {
    getSnapshot: () => state,
    start: () => undefined,
    stop: () => undefined,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const publish = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    catalogReads,
    disconnect: () =>
      publish({ _tag: "Reconnecting", attempt: 1, environmentId }),
    recordOpened,
    requirePairing: () => publish({ _tag: "PairingRequired" }),
    session,
  };
}

function identity() {
  return {
    email: "alex@example.test",
    name: "Alex",
    timestampSeconds: 1_777_777_777,
    timezoneOffsetMinutes: 120,
  };
}
