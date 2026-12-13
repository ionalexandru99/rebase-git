import {
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { type Browser, chromium, expect, test } from "@playwright/test";
import { stopServer } from "#server/cli/background-server.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";
import { runOnVirtualDisplay } from "#tests-support/virtual-display.ts";

const execFileAsync = promisify(execFile);

interface PackagedApplication {
  readonly browser?: Browser;
  readonly process: ChildProcessWithoutNullStreams;
}

runOnVirtualDisplay();

const packagedTest = test.extend<{
  application: PackagedApplication & { home: string };
}>({
  application: async ({}, use) => {
    const testHome = await mkdtemp(join(tmpdir(), "rebase release șț "));
    try {
      const application = await launchPackagedApplication(
        await createTestEnvironment(testHome),
      );
      try {
        await use({ ...application, home: testHome });
      } finally {
        await closePackagedApplication(application);
      }
    } finally {
      await stopServer(testHome);
      await expect
        .poll(() =>
          removeTemporaryDirectory(testHome).then(
            () => "removed",
            errorMessage,
          ),
        )
        .toBe("removed");
    }
  },
});

packagedTest(
  "launches the packaged application with its product identity",
  async ({ application }) => {
    const packageMetadata = JSON.parse(
      await readFile("package.json", "utf8"),
    ) as {
      readonly version: string;
    };
    const context = application.browser?.contexts()[0];
    if (context === undefined) {
      throw new Error("The packaged application did not create a context.");
    }
    const window = context.pages()[0] ?? (await context.waitForEvent("page"));
    await expect(window.getByRole("status")).toHaveText("Available");
    const env = await createTestEnvironment(application.home);
    env.PATH = binDirectory(application.home);
    await access(
      join(env.PATH, process.platform === "win32" ? "rebase.cmd" : "rebase"),
    );
    const command =
      process.platform === "win32"
        ? (process.env.ComSpec ?? "cmd.exe")
        : "rebase";
    const args = process.platform === "win32" ? ["/d", "/c", "rebase.cmd"] : [];
    const { stdout } = await execFileAsync(command, [...args, "status"], {
      env,
      cwd: application.home,
    });
    expect(stdout).toContain(`Rebase ${packageMetadata.version} is running.`);
    const { stdout: opened } = await execFileAsync(command, args, {
      env,
      cwd: application.home,
    });
    expect(opened).toContain("Pairing URL: http://localhost:");
    await window.bringToFront();
    await expect
      .poll(() =>
        window.evaluate(
          () => document.visibilityState === "visible" && document.hasFocus(),
        ),
      )
      .toBe(true);
    await window.getByRole("button", { name: "Settings" }).click();
    await expect(
      window.getByRole("navigation", { name: "Settings" }),
    ).toBeVisible();
    await expect(
      window.getByRole("heading", { level: 1, name: "General" }),
    ).toBeVisible();
    await expect(
      window.getByText(packageMetadata.version, { exact: true }),
    ).toBeVisible();
    await window.getByRole("button", { name: "View diagnostics" }).click();
    await expect(
      window.getByText("Process monitor", { exact: true }),
    ).toBeVisible();
    await expect(window.getByText(` ${process.arch} · up `)).toBeVisible();
  },
);

test("loads the terminal from the packaged application", async () => {
  const resources =
    process.platform === "darwin"
      ? resolve(packagedExecutable(), "..", "..", "Resources")
      : resolve(packagedExecutable(), "..", "resources");
  const runtime = join(resources, "runtime");
  const { stdout } = await execFileAsync(
    join(runtime, process.platform === "win32" ? "node.exe" : "node"),
    [
      "-e",
      [
        `const load = require("node:module").createRequire(${JSON.stringify(join(runtime, "package.json"))});`,
        'const shell = process.platform === "win32" ? process.env.ComSpec : "/bin/sh";',
        'const terminal = load("@lydell/node-pty").spawn(shell, [], { cols: 80, rows: 24 });',
        'terminal.onExit(() => { console.log("terminal exited"); process.exit(0); });',
        'terminal.write("exit\\r");',
      ].join("\n"),
    ],
    { cwd: runtime },
  );
  expect(stdout).toContain("terminal exited");
});

function binDirectory(home: string) {
  return join(home, process.platform === "win32" ? ".rebase" : ".local", "bin");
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
  const commands =
    process.platform === "win32"
      ? ["rebase.cmd", "rebase.exe", "rebase.bat"]
      : ["rebase"];
  const path = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(
      (dir) => dir && !commands.some((name) => existsSync(join(dir, name))),
    );
  for (const key of Object.keys(environment))
    if (key.toLowerCase() === "path") delete environment[key];
  environment.PATH = [binDirectory(testHome), ...path].join(delimiter);
  environment.BROWSER = "none";
  environment.ZDOTDIR = testHome;
  environment.APPDATA = applicationData;
  environment.HOME = testHome;
  environment.LOCALAPPDATA = localApplicationData;
  environment.USERPROFILE = testHome;
  environment.XDG_CONFIG_HOME = testHome;
  delete environment.ELECTRON_RUN_AS_NODE;
  return environment;
}

async function launchPackagedApplication(environment: Record<string, string>) {
  const childProcess = spawn(
    packagedExecutable(),
    [
      "--ozone-platform=x11",
      "--remote-debugging-port=0",
      "--disable-gpu-sandbox",
      "--no-sandbox",
    ],
    {
      env: environment,
    },
  );
  const application: PackagedApplication = { process: childProcess };

  try {
    const devTools = await devToolsEndpoint(childProcess);
    reportStartup(devTools.milliseconds);
    try {
      const browser = await chromium.connectOverCDP(devTools.endpoint);
      return { browser, process: childProcess };
    } catch (error) {
      throw new Error(
        `Could not connect to the packaged application: ${errorMessage(error)}\n${devTools.output()}`,
      );
    }
  } catch (error) {
    await closePackagedApplication(application);
    throw error;
  }
}

function reportStartup(milliseconds: number) {
  const description = `${Math.round(milliseconds)} ms`;
  test.info().annotations.push({ type: "startup", description });
  console.log(
    `The packaged application printed its DevTools endpoint after ${description}.`,
  );
}

function devToolsEndpoint(childProcess: ChildProcessWithoutNullStreams) {
  const started = performance.now();
  return new Promise<{
    readonly endpoint: string;
    readonly milliseconds: number;
    readonly output: () => string;
  }>((resolveEndpoint, rejectEndpoint) => {
    let output = "";
    let settled = false;

    const read = (chunk: Buffer) => {
      if (settled) return;
      output += chunk.toString();
      process.stdout.write(chunk);
      const endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(output)?.[1];
      if (endpoint !== undefined) succeed(endpoint);
    };
    const processError = (error: Error) => fail(error.message);
    const processExit = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ) => {
      fail(
        `The packaged application exited before startup with code ${code} and signal ${signal}.`,
      );
    };
    const cleanUp = () => {
      childProcess.off("error", processError);
      childProcess.off("exit", processExit);
    };
    const succeed = (endpoint: string) => {
      if (settled) return;
      settled = true;
      cleanUp();
      resolveEndpoint({
        endpoint,
        milliseconds: performance.now() - started,
        output: () => output,
      });
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanUp();
      rejectEndpoint(new Error(`${message}\n${output}`));
    };

    childProcess.stdout.on("data", read);
    childProcess.stderr.on("data", read);
    childProcess.once("error", processError);
    childProcess.once("exit", processExit);
  });
}

async function closePackagedApplication(application: PackagedApplication) {
  await application.browser?.close().catch(() => undefined);
  if (hasExited(application.process)) return;

  const exited = once(application.process, "exit");
  if (process.platform === "win32") await stopProcessTree(application.process);
  else application.process.kill();
  await exited;
}

function hasExited(childProcess: ChildProcessWithoutNullStreams) {
  return childProcess.exitCode !== null || childProcess.signalCode !== null;
}

async function stopProcessTree(childProcess: ChildProcessWithoutNullStreams) {
  if (childProcess.pid === undefined) {
    throw new Error("The packaged application has no process identifier.");
  }
  await execFileAsync("taskkill.exe", [
    "/pid",
    childProcess.pid.toString(),
    "/t",
    "/f",
  ]).catch(() => undefined);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function packagedExecutable() {
  const architecture = process.arch === "arm" ? "armv7l" : process.arch;
  const architectureSuffix = architecture === "x64" ? "" : `-${architecture}`;

  switch (process.platform) {
    case "darwin":
      return resolve(
        "release",
        `mac${architectureSuffix}`,
        "Rebase.app",
        "Contents",
        "MacOS",
        "Rebase",
      );
    case "linux":
      return resolve(
        "release",
        `linux${architectureSuffix}-unpacked`,
        "rebase-git",
      );
    case "win32":
      return resolve(
        "release",
        `win${architectureSuffix}-unpacked`,
        "Rebase.exe",
      );
    default:
      throw new Error(
        `Unsupported release smoke platform: ${process.platform}`,
      );
  }
}
