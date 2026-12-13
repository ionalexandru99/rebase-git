import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { installNode } from "#packaging/bundled-node.ts";
import { releaseArchiveName, tarCommand } from "#server/cli/self-update.ts";

const execute = promisify(execFile);
const windows = process.platform === "win32";
const key = `${process.platform}-${process.arch}`;
const packageMetadata = JSON.parse(await readFile("package.json", "utf8")) as {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly version: string;
};
const providedDist = process.argv[2];
const dist = resolve(providedDist ?? "dist");
const stage = resolve("release", `archive-${key}`);
const archive = resolve("release", releaseArchiveName(packageMetadata.version));
const processMonitor = join(stage, "process-monitor", key);

if (providedDist === undefined) await buildPackage();
else if (!existsSync(join(dist, "runtime.js")))
  throw new Error(`${dist} has no runtime.js. Run pnpm build:package first.`);
await rm(stage, { force: true, recursive: true });
await mkdir(join(stage, "bin"), { recursive: true });
await Promise.all([
  cp(join(dist, "runtime.js"), join(stage, "runtime.js")),
  cp(join(dist, "web"), join(stage, "web"), { recursive: true }),
  cp(join(dist, "migrations"), join(stage, "migrations"), { recursive: true }),
  cp(join(dist, "process-monitor", key), processMonitor, { recursive: true }),
  cp("LICENSE", join(stage, "LICENSE")),
]);
if (!windows)
  await chmod(join(processMonitor, "rebase-process-monitor"), 0o755);
await installNode(stage, process.arch);
await installTerminal();
await writeFile(
  join(stage, "package.json"),
  `${JSON.stringify({ private: true, type: "module" })}\n`,
);
await writeLaunchers();
await rm(archive, { force: true });
const entries = await readdir(stage);
await execute(
  tarCommand(),
  [windows ? "-acf" : "-czf", relative(stage, archive), ...entries],
  { cwd: stage, env: { ...process.env, COPYFILE_DISABLE: "1" } },
);
await rm(stage, { force: true, recursive: true });
console.log(archive);

async function buildPackage() {
  await execute(
    windows ? (process.env.ComSpec ?? "cmd.exe") : "pnpm",
    windows ? ["/d", "/c", "pnpm.cmd", "build:package"] : ["build:package"],
  );
}

async function installTerminal() {
  const terminal = "@lydell/node-pty";
  const npmArguments = [
    "install",
    "--prefix",
    stage,
    "--no-save",
    "--no-package-lock",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    `${terminal}@${packageMetadata.dependencies[terminal]}`,
  ];
  await execute(
    windows ? process.execPath : "npm",
    windows
      ? [
          join(
            dirname(process.execPath),
            "node_modules",
            "npm",
            "bin",
            "npm-cli.js",
          ),
          ...npmArguments,
        ]
      : npmArguments,
  );
}

async function writeLaunchers() {
  if (windows) {
    await writeFile(
      join(stage, "bin", "rebase.cmd"),
      '@"%~dp0..\\node.exe" "%~dp0..\\runtime.js" %*\r\n',
    );
    return;
  }
  const launcher = join(stage, "bin", "rebase");
  await writeFile(
    launcher,
    [
      "#!/bin/sh",
      'dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
      'exec "$dir/../node" "$dir/../runtime.js" "$@"',
      "",
    ].join("\n"),
  );
  await chmod(launcher, 0o755);
}
