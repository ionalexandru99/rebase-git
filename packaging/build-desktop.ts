import { execFile } from "node:child_process";
import { cp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { buildProcessMonitor } from "#packaging/build-process-monitor.ts";

const packageMetadata = JSON.parse(await readFile("package.json", "utf8")) as {
  readonly version: string;
};
const outputDirectory = "src/apps/desktop/dist/package";
const runtime = "src/apps/desktop/dist/runtime";
const productVersion = process.env.RELEASE_VERSION ?? packageMetadata.version;
const execute = promisify(execFile);
const packageManagerCommand =
  process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "pnpm";
const packageManagerArguments =
  process.platform === "win32"
    ? ["/d", "/c", "pnpm.cmd", "build:web"]
    : ["build:web"];

await execute(packageManagerCommand, packageManagerArguments, {
  env: { ...process.env, REBASE_PRODUCT_VERSION: productVersion },
});

const processMonitorKey = `${process.platform}-${process.env.TARGET_ARCH ?? process.arch}`;
const processMonitor = await buildProcessMonitor(processMonitorKey);
await rm(runtime, { force: true, recursive: true });
await mkdir(runtime, { recursive: true });
await rm(outputDirectory, { force: true, recursive: true });
await mkdir(outputDirectory, { recursive: true });
await Promise.all([
  cp(processMonitor, `${runtime}/process-monitor/${processMonitorKey}`, {
    recursive: true,
  }),
  cp("src/apps/desktop/assets", `${outputDirectory}/assets`, {
    recursive: true,
  }),
  cp("src/apps/server/persistence/migrations", `${runtime}/migrations`, {
    recursive: true,
  }),
  cp("src/apps/web/dist/web", `${runtime}/web`, { recursive: true }),
  writeFile(
    join(runtime, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  ),
  copyTerminal(),
  build({
    banner: {
      js: 'import { createRequire as createNodeRequire } from "node:module"; const require = createNodeRequire(import.meta.url);',
    },
    bundle: true,
    conditions: ["node", "import"],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      REBASE_PRODUCT_VERSION: JSON.stringify(productVersion),
    },
    entryPoints: {
      "runtime/runtime": "src/apps/server/cli.ts",
      "package/main": "src/apps/desktop/main.ts",
    },
    external: ["electron", "@lydell/node-pty"],
    format: "esm",
    minifySyntax: true,
    outdir: "src/apps/desktop/dist",
    platform: "node",
    target: "node24",
  }),
  build({
    bundle: true,
    conditions: ["node", "import"],
    entryPoints: ["src/apps/desktop/preload.ts"],
    external: ["electron"],
    format: "cjs",
    minifySyntax: true,
    outfile: `${outputDirectory}/preload.cjs`,
    platform: "node",
    target: "node24",
  }),
]);

async function copyTerminal() {
  const terminal = dirname(await realpath("node_modules/@lydell/node-pty"));
  for (const name of ["node-pty", `node-pty-${processMonitorKey}`]) {
    await cp(
      await realpath(join(terminal, name)),
      join(runtime, "node_modules", "@lydell", name),
      { recursive: true },
    );
  }
}
