import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startEnvironmentServer } from "#tests-support/environment-server.ts";
import { createRepository } from "#tests-support/git.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";

test("keeps the shell across reload and reconnects after restarting the server with a terminal attached", async ({
  page,
}) => {
  const testHome = await mkdtemp(join(tmpdir(), "rebase-terminal-e2e-"));
  await createRepository(join(testHome, "rebase-test"));
  const start = () =>
    startEnvironmentServer(testHome, [], { SHELL: "/bin/sh" });
  let server = start();
  const stop = async () => {
    server.child.kill("SIGTERM");
    await expect.poll(() => server.child.exitCode).toBe(0);
  };

  try {
    await page.goto(await server.waitForPairingUrl());
    await page.getByRole("button", { name: "Browse files" }).click();
    const picker = page.getByRole("dialog", { name: "Choose repository" });
    await picker
      .getByRole("button", { name: /^rebase-test Repository/ })
      .click();
    await picker
      .getByRole("button", { name: "Open rebase-test", exact: true })
      .click();

    await page.getByRole("button", { name: "Show terminal" }).click();
    await expect(page.getByRole("tab", { name: "Terminal 1" })).toBeVisible();
    await page.keyboard.type(
      'test "$(git rev-parse --is-inside-work-tree)" = true && echo $((40 + 2))',
    );
    await page.keyboard.press("Enter");
    const terminal = page.getByRole("region", { name: "Terminal" });
    await expect(terminal).toContainText("42");

    await page.reload();
    await expect(terminal).toContainText("42");
    await expect(
      page.getByRole("button", { name: "Hide terminal" }),
    ).toBeVisible();

    const status = page
      .getByRole("navigation", { name: "Projects" })
      .getByRole("status");
    await stop();
    await expect(status).toHaveText("Reconnecting");

    server = start();
    await server.waitForPairingUrl();
    await expect(status).toHaveText("Available");
    await stop();
  } finally {
    if (server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill("SIGKILL");
      await once(server.child, "exit");
    }
    await removeTemporaryDirectory(testHome);
  }
});
