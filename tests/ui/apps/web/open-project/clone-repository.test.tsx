import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  type CloneRepository,
  RepositoryCatalogApi,
} from "#contracts/repository-catalog/repository-catalog.contract.ts";
import {
  type HostRepositories,
  SourceControlApi,
} from "#contracts/source-control/source-control.contract.ts";
import {
  fakeRequests,
  rejected,
  respond,
} from "#tests-support/fake-requests.ts";
import { catalogEntry, hostRepositories } from "#tests-support/fixtures.ts";
import { render } from "#tests-support/render.tsx";
import { OpenProjectScreen } from "#web/features/open-project/open-project-screen.tsx";

describe("cloning from the open project screen", () => {
  it("clones a GitHub repository found by search, shows its progress and opens it", async () => {
    const requested: CloneRepository[] = [];
    let finish: () => void = () => {};
    const opened = vi.fn();
    await renderScreen(
      respond(RepositoryCatalogApi.clone, (input, { progress }) => {
        requested.push(input);
        progress?.({ percent: 46, largeFiles: false });
        return new Promise((resolve) => {
          finish = () =>
            resolve(
              catalogEntry({
                id: input.repositoryId,
                name: "checkout-service",
                path: input.path,
              }),
            );
        });
      }),
      opened,
    );

    await userEvent.type(search(), "check");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(page.getByRole("textbox", { name: "Clone into" }))
      .toHaveValue("/home/alex/code/checkout-service");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        page.getByRole("progressbar", { name: "Cloning checkout-service" }),
      )
      .toHaveAttribute("aria-valuenow", "46");
    finish();

    await expect
      .poll(() => opened.mock.calls[0]?.[0])
      .toMatchObject({ name: "checkout-service" });
    expect(requested).toEqual([
      {
        repositoryId: expect.any(String),
        url: "git@github.com:acme/checkout-service.git",
        path: "/home/alex/code/checkout-service",
      },
    ]);
  });

  it("clones a pasted URL without showing its credentials and explains a refused folder", async () => {
    const requested: CloneRepository[] = [];
    await renderScreen(
      respond(RepositoryCatalogApi.clone, (input) => {
        requested.push(input);
        throw rejected({
          _tag: "RepositoryNotCreated",
          reason: "DestinationNotEmpty",
        });
      }),
    );

    await userEvent.type(
      search(),
      "https://alex:secret@git.example.com/acme/legacy.git",
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(page.getByRole("textbox", { name: "Clone into" }))
      .toHaveValue("/home/alex/code/legacy");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(page.getByText("This folder already exists and isn't empty."))
      .toBeVisible();
    await expect
      .element(
        page.getByRole("option", { name: /git\.example\.com\/acme\/legacy/ }),
      )
      .toBeVisible();
    expect(page.getByText(/secret/).elements()).toHaveLength(0);
    expect(requested[0]?.path).toBe("/home/alex/code/legacy");
  });

  it("keeps a clone's progress, destination and Cancel with its URL while the search changes", async () => {
    const signals: AbortSignal[] = [];
    await renderScreen(
      respond(RepositoryCatalogApi.clone, (_input, { progress, signal }) => {
        if (signal !== undefined) signals.push(signal);
        progress?.({ percent: 46, largeFiles: false });
        return new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        );
      }),
    );

    await startClone("git://example.com/alpha.git", "/srv/alpha-copy");
    await searchFor("git://example.com/beta.git");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(page.getByRole("textbox", { name: "Clone into" }))
      .toHaveValue("/home/alex/code/beta");
    expect(page.getByRole("progressbar").elements()).toHaveLength(0);

    await searchFor("git://example.com/alpha.git");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(page.getByRole("progressbar", { name: "Cloning alpha" }))
      .toHaveAttribute("aria-valuenow", "46");
    await expect.element(page.getByText("/srv/alpha-copy")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    await expect.poll(() => signals[0]?.aborted).toBe(true);
  });

  it("leaves the user in place when a clone they moved away from finishes", async () => {
    let finish: () => void = () => {};
    const shown = vi.fn();
    const added = vi.fn();
    await renderScreen(
      respond(
        RepositoryCatalogApi.clone,
        (input) =>
          new Promise((resolve) => {
            finish = () =>
              resolve(catalogEntry({ id: input.repositoryId, name: "alpha" }));
          }),
      ),
      shown,
      undefined,
      added,
    );

    await startClone("git://example.com/alpha.git", "/srv/alpha-copy");
    await searchFor("git://example.com/beta.git");
    finish();

    await expect
      .poll(() => added.mock.calls[0]?.[0])
      .toMatchObject({ name: "alpha" });
    expect(shown).not.toHaveBeenCalled();
  });

  it("hides each GitLab account, names its server and collapses them apart", async () => {
    await renderScreen(respond(
      RepositoryCatalogApi.clone,
      () => new Promise(() => {}),
    ), () => {}, [
      hostRepositories({
        kind: "gitlab",
        host: "gitlab.com",
        account: "tanuki",
        repositories: [{ name: "group/rebase" }],
      }),
      hostRepositories({
        kind: "gitlab",
        host: "git.example.com",
        account: "tanuki",
        repositories: [{ name: "team/storefront" }],
      }),
    ]);

    expect(page.getByText("tanuki").elements()).toHaveLength(0);
    await page
      .getByRole("button", { name: "Show GitLab account on gitlab.com" })
      .click();
    await expect
      .element(
        page.getByRole("button", {
          name: "Hide GitLab account tanuki on gitlab.com",
        }),
      )
      .toHaveTextContent("tanuki");
    await page
      .getByRole("button", {
        name: "Collapse GitLab tanuki on git.example.com",
      })
      .click();

    await expect
      .element(page.getByRole("option", { name: /group\/rebase/ }))
      .toBeVisible();
    expect(
      page.getByRole("option", { name: /team\/storefront/ }).elements(),
    ).toHaveLength(0);
  });
});

function search() {
  return page.getByRole("searchbox", { name: "Search repositories" });
}

async function searchFor(query: string) {
  await userEvent.clear(search());
  await userEvent.type(search(), query);
}

async function startClone(url: string, path: string) {
  await searchFor(url);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  const destination = page.getByRole("textbox", { name: "Clone into" });
  await userEvent.clear(destination);
  await userEvent.type(destination, `${path}{Enter}`);
  await expect.element(page.getByRole("progressbar")).toBeVisible();
}

async function renderScreen(
  clone: ReturnType<typeof respond<typeof RepositoryCatalogApi.clone>>,
  onRepositoryRemembered: (repository: unknown) => void = () => {},
  hosts: readonly HostRepositories[] = [
    hostRepositories({
      repositories: [
        { name: "acme/checkout-service", private: true },
        { name: "alex/dotfiles" },
      ],
    }),
  ],
  onRepositoryAdded: (repository: unknown) => void = () => {},
) {
  return render(
    <OpenProjectScreen
      onOpenRepository={() => {}}
      onOpenSettings={() => {}}
      onRepositoryAdded={onRepositoryAdded}
      onRepositoryRemembered={onRepositoryRemembered}
    />,
    {
      environment: {
        requests: fakeRequests(
          respond(RepositoryCatalogApi.list, () => ({ repositories: [] })),
          respond(RepositoryCatalogApi.defaults, () => ({
            cloneFolder: "/home/alex/code",
            initialBranch: "main",
          })),
          respond(SourceControlApi.cloneable, () => hosts),
          clone,
        ),
      },
    },
  );
}
