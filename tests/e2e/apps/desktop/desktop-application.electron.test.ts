import { execFile } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { DesktopHostBridge } from "#contracts/desktop-host/desktop-host.contract.ts";
import { stopServer } from "#server/cli/background-server.ts";
import { createRepository, git } from "#tests-support/git.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";
import { runOnVirtualDisplay } from "#tests-support/virtual-display.ts";

runOnVirtualDisplay();

test("opens, closes, and reopens a recent repository after restart", async () => {
  const testHome = await mkdtemp(join(tmpdir(), "rebase-electron-e2e-"));

  try {
    const repositoryPath = join(testHome, "rebase-test");
    await createRepository(repositoryPath, {
      commits: ["initial", "follow-up"],
    });
    const environment = await createTestEnvironment(testHome);
    const application = await launchApplication(environment);
    try {
      const window = await connectedWindow(application);
      const credential = await environmentCredential(window);
      expect(credential).toMatch(/^rebase\.v1\./);
      await window.reload();
      await expect(window.getByRole("status")).toHaveText("Available");
      expect(await environmentCredential(window)).toBe(credential);
      await openRepository(window, "rebase-test");
      const commit = window
        .getByRole("grid", { name: "Commit history" })
        .getByRole("row", { name: /^initial,/ });
      await expect(commit).toHaveAttribute("aria-selected", "false");
      await commit.click();
      await expect(commit).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => hasCompletedHistory(window)).toBe(true);

      const projects = window.getByRole("navigation", { name: "Projects" });
      await expect(
        projects.getByRole("button", { name: "Close rebase-test" }),
      ).toBeVisible();
      await projects.getByRole("button", { name: "Close rebase-test" }).click();
      await expect(recentRepository(window, "rebase-test")).toBeVisible();
    } finally {
      await application.close();
    }

    const restartedApplication = await launchApplication(environment);
    try {
      const restartedWindow = await connectedWindow(restartedApplication);
      const repository = recentRepository(restartedWindow, "rebase-test");
      await expect(repository).toBeVisible();
      await repository.click();
      const history = restartedWindow.getByRole("grid", {
        name: "Commit history",
      });
      const initial = history.getByRole("row", { name: /^initial,/ });
      await expect(
        history.getByRole("row", { name: /^follow-up,/ }),
      ).toBeVisible();

      await restartedWindow.context().setOffline(true);
      await initial.click();
      await expect(initial).toHaveAttribute("aria-selected", "true");
      await restartedWindow.context().setOffline(false);
    } finally {
      await restartedApplication.close();
    }
  } finally {
    await stopServer(testHome);
    await removeTemporaryDirectory(testHome);
  }
});

const execute = promisify(execFile);

async function cli(
  env: Record<string, string>,
  cwd: string,
  ...args: string[]
) {
  const { stdout } = await execute(
    process.execPath,
    [resolve("src/apps/server/cli.ts"), ...args],
    { env, cwd },
  );
  return stdout;
}

function pairingUrl(output: string) {
  const url = output.match(/^Pairing URL: (\S+)$/m)?.[1];
  if (!url) throw new Error(output);
  return url;
}

test("shares live history and a running terminal between Electron and the CLI browser across desktop restarts", async ({
  page,
}) => {
  const home = await mkdtemp(join(tmpdir(), "rebase e2e șț "));
  const repository = join(home, "my repo șț");
  const env = await createTestEnvironment(home);
  let application: ElectronApplication | undefined;
  try {
    await createRepository(repository);
    application = await launchApplication(env);
    const desktop = await connectedWindow(application);
    await openRepository(desktop, "my repo șț");
    await expect(desktop.getByRole("row", { name: /^initial,/ })).toBeVisible();
    const opened = pairingUrl(await cli(env, repository));
    expect((await page.goto(opened))?.status()).toBe(200);
    await expect(page.getByRole("status")).toHaveText("Available");
    await page.goto(pairingUrl(await cli(env, repository, ".")));
    await expect(page.getByRole("row", { name: /^initial,/ })).toBeVisible();
    const status = await cli(env, home, "status");
    await git(repository, "commit", "--allow-empty", "-m", "shared change");
    for (const client of [desktop, page]) {
      await expect(
        client.getByRole("row", { name: /^shared change,/ }),
      ).toBeVisible();
    }
    await desktop.getByRole("button", { name: "Show terminal" }).click();
    await expect(
      desktop.getByRole("tab", { name: "Terminal 1" }),
    ).toBeVisible();
    await desktop.keyboard.type(
      "echo $((30+7)) && read answer && echo $((answer+1))",
    );
    await desktop.keyboard.press("Enter");
    await expect(
      desktop.getByRole("region", { name: "Terminal" }),
    ).toContainText("37");
    await application.close();
    application = undefined;
    await page.getByRole("button", { name: "Show terminal" }).click();
    const terminal = page.getByRole("region", { name: "Terminal" });
    await expect(terminal).toContainText("37");
    await page.keyboard.type("41");
    await page.keyboard.press("Enter");
    await expect(terminal).toContainText("42");
    application = await launchApplication(env);
    await connectedWindow(application);
    expect(await cli(env, home, "status")).toBe(status);
  } finally {
    await application?.close();
    await stopServer(home);
    await removeTemporaryDirectory(home);
  }
});

for (const order of ["CLI first", "simultaneous"] as const) {
  test(`connects Electron and the browser to the same server (${order})`, async ({
    page,
  }) => {
    const home = await mkdtemp(join(tmpdir(), "rebase startup "));
    const env = await createTestEnvironment(home);
    let application: ElectronApplication | undefined;
    try {
      const repo = join(home, "cold start");
      await createRepository(repo);
      const opening = cli(env, repo, ".");
      const before =
        order === "CLI first"
          ? await opening.then(() => cli(env, home, "status"))
          : undefined;
      application = await launchApplication(env);
      const url = pairingUrl(await opening);
      await page.goto(url);
      const desktop = await connectedWindow(application);
      await expect(page.getByRole("row", { name: /^initial,/ })).toBeVisible();
      const origin = await desktop.evaluate(
        () => window.rebaseHost?.environmentOrigin,
      );
      expect(origin).toBe(new URL(url).origin);
      const status = await cli(env, home, "status");
      if (before) expect(status).toBe(before);
      await page.close();
      await application.close();
      application = undefined;
      expect(await cli(env, home, "status")).toBe(status);
    } finally {
      await application?.close();
      await stopServer(home);
      await removeTemporaryDirectory(home);
    }
  });
}

async function createTestEnvironment(testHome: string) {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const applicationData = join(testHome, "AppData", "Roaming");
  const localApplicationData = join(testHome, "AppData", "Local");
  await Promise.all([
    mkdir(applicationData, { recursive: true }),
    mkdir(localApplicationData, { recursive: true }),
  ]);
  environment.BROWSER = "none";
  if (process.platform === "linux") environment.LANG = "C.UTF-8";
  environment.SHELL = "/bin/sh";
  environment.APPDATA = applicationData;
  environment.HOME = testHome;
  environment.LOCALAPPDATA = localApplicationData;
  environment.USERPROFILE = testHome;
  environment.XDG_CONFIG_HOME = testHome;
  delete environment.ELECTRON_RUN_AS_NODE;
  return environment;
}

function launchApplication(environment: Record<string, string>) {
  return electron.launch({
    args: [
      resolve("src/apps/desktop/dist/package/main.js"),
      "--ozone-platform=x11",
      "--disable-gpu",
      "--no-sandbox",
    ],
    env: environment,
  });
}

async function connectedWindow(application: ElectronApplication) {
  const window = await application.firstWindow();
  const projects = window.getByRole("navigation", { name: "Projects" });
  await expect(projects.getByRole("status")).toHaveText("Available");
  return window;
}

async function openRepository(window: Page, repositoryName: string) {
  await window.getByRole("button", { name: "Browse files" }).click();
  const picker = window.getByRole("dialog", { name: "Choose repository" });
  await expect(picker).toBeVisible();
  await picker
    .getByRole("button")
    .filter({ hasText: repositoryName })
    .first()
    .click();
  await picker
    .getByRole("button", { name: `Open ${repositoryName}`, exact: true })
    .click();
  await expect(picker).not.toBeVisible();
}

function environmentCredential(window: Page) {
  return window.evaluate(() =>
    (
      globalThis as { readonly rebaseHost?: DesktopHostBridge }
    ).rebaseHost?.getEnvironmentCredential(),
  );
}

function recentRepository(window: Page, repositoryName: string) {
  return window
    .getByRole("main", { name: "Open project" })
    .getByRole("option")
    .filter({ hasText: repositoryName })
    .first();
}

async function hasCompletedHistory(page: Page) {
  return page.evaluate(
    () =>
      new Promise<boolean>((resolve, reject) => {
        const request = indexedDB.open("rebase-repository-history");
        let createdDatabase = false;
        request.onupgradeneeded = () => {
          createdDatabase = true;
          request.transaction?.abort();
        };
        request.onerror = () => {
          if (createdDatabase) {
            resolve(false);
            return;
          }
          reject(request.error);
        };
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("repositories")) {
            database.close();
            resolve(false);
            return;
          }
          const transaction = database.transaction("repositories", "readonly");
          const repositories = transaction.objectStore("repositories").getAll();
          repositories.onerror = () => {
            database.close();
            reject(repositories.error);
          };
          repositories.onsuccess = () => {
            database.close();
            resolve(
              repositories.result.some(
                (repository: { tips?: unknown }) =>
                  repository.tips !== undefined,
              ),
            );
          };
        };
      }),
  );
}
