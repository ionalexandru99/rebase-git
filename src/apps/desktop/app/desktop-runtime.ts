import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  appendFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { lt, valid } from "semver";
import { readRuntimeMarker } from "#server/app/runtime/runtime-marker.ts";
import { isFileSystemError, isMissingPath } from "#server/error-inspection.ts";
import { environmentPaths } from "#server/persistence/storage/environment-paths.ts";

const execute = promisify(execFile);
const windows = process.platform === "win32";

export async function installDesktopRuntime(
  home: string,
  source: string,
  version: string,
) {
  const paths = environmentPaths(join(home, ".rebase"));
  const root = join(paths.runtimeDirectory, "desktop");
  const directory = join(root, `${version}-${process.arch}`);
  const runtime = join(directory, "runtime.js");
  const node = join(directory, windows ? "node.exe" : "node");
  if (!existsSync(runtime)) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const staging = join(root, randomUUID());
    try {
      await cp(source, staging, { recursive: true });
      await rename(staging, directory);
    } catch (error) {
      if (!existsSync(runtime)) throw error;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  try {
    await installCommand(home, root, basename(directory));
    const server = await readRuntimeMarker(paths.runtimeMarker);
    await removeOldRuntimes(root, version, server?.version);
  } catch (error) {
    console.warn("Could not finish setting up the rebase command.", error);
  }
  return { command: node, arguments: [runtime] as const };
}

async function removeOldRuntimes(
  root: string,
  version: string,
  running: string | undefined,
) {
  const suffix = `-${process.arch}`;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(suffix)) continue;
    const previous = entry.name.slice(0, -suffix.length);
    if (
      previous !== running &&
      valid(previous) === previous &&
      lt(previous, version)
    )
      await rm(join(root, entry.name), { recursive: true, force: true });
  }
}

async function installCommand(home: string, root: string, version: string) {
  const bin = windows
    ? join(home, ".rebase", "bin")
    : join(home, ".local", "bin");
  const name = windows ? "rebase.cmd" : "rebase";
  const path = (process.env.PATH ?? "").split(delimiter);
  const names = windows ? ["rebase.exe", "rebase.cmd", "rebase.bat"] : [name];
  const launcher = join(bin, name);
  if (
    !existsSync(launcher) &&
    path.some((dir) => dir && names.some((file) => existsSync(join(dir, file))))
  )
    return;
  const target = join(root, name);
  const contents = windows
    ? `@"%~dp0${version}\\node.exe" "%~dp0${version}\\runtime.js" %*\r\n`
    : `#!/bin/sh\ndir="$HOME/.rebase/runtime/desktop/${version}"\nexec "$dir/node" "$dir/runtime.js" "$@"\n`;
  if ((await readText(target)) !== contents) {
    const temporary = `${target}.${randomUUID()}`;
    await writeFile(temporary, contents, { mode: 0o755 });
    await rename(temporary, target);
  }
  await mkdir(bin, { recursive: true });
  const shim = windows
    ? '@"%~dp0..\\runtime\\desktop\\rebase.cmd" %*\r\n'
    : '#!/bin/sh\nexec "$HOME/.rebase/runtime/desktop/rebase" "$@"\n';
  try {
    await writeFile(launcher, shim, { flag: "wx", mode: 0o755 });
  } catch (error) {
    if (!isFileSystemError(error) || error.code !== "EEXIST") throw error;
    if ((await readText(launcher)) !== shim) return;
  }
  if (!path.includes(bin)) await addToPath(home, bin);
}

async function readText(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingPath(error)) return undefined;
    throw error;
  }
}

async function addToPath(home: string, bin: string) {
  if (windows) {
    await execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
      $ErrorActionPreference = 'Stop'
      $path = [Environment]::GetEnvironmentVariable('Path', 'User')
      if (($path -split ';') -notcontains $env:REBASE_BIN) {
        [Environment]::SetEnvironmentVariable('Path', (@($path, $env:REBASE_BIN) | Where-Object { $_ }) -join ';', 'User')
      }
    `,
      ],
      { env: { ...process.env, REBASE_BIN: bin }, windowsHide: true },
    );
    return;
  }
  const shell = basename(process.env.SHELL ?? "sh");
  const profile = shellProfile(home, shell);
  const line =
    shell === "fish"
      ? 'fish_add_path "$HOME/.local/bin"'
      : 'export PATH="$HOME/.local/bin:$PATH"';
  if ((await readText(profile))?.split("\n").includes(line)) return;
  await mkdir(dirname(profile), { recursive: true });
  await appendFile(profile, `\n${line}\n`);
}

function shellProfile(home: string, shell: string) {
  if (shell === "fish")
    return join(
      process.env.XDG_CONFIG_HOME || join(home, ".config"),
      "fish",
      "config.fish",
    );
  if (shell === "zsh") return join(process.env.ZDOTDIR ?? home, ".zshrc");
  if (shell !== "bash") return join(home, ".profile");
  if (process.platform !== "darwin") return join(home, ".bashrc");
  return (
    [".bash_profile", ".bash_login", ".profile"]
      .map((file) => join(home, file))
      .find(existsSync) ?? join(home, ".bash_profile")
  );
}
