import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { loginShellPath } from "#desktop/app/desktop-application.ts";
import { installDesktopRuntime } from "#desktop/app/desktop-runtime.ts";
import { removeTemporaryDirectory } from "#tests-support/temporary-directory.ts";

const directories = new Set<string>();

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    [...directories].map((directory) => removeTemporaryDirectory(directory)),
  );
  directories.clear();
});

describe.skipIf(process.platform === "win32")("login shell PATH", () => {
  it("adds the command to the configured fish profile", async () => {
    const home = await mkdtemp(join(tmpdir(), "rebase fish "));
    directories.add(home);
    const config = join(home, "custom config");
    const source = join(home, "app");
    await mkdir(source);
    await writeFile(join(source, "runtime.js"), "server");
    vi.stubEnv("SHELL", "/usr/bin/fish");
    vi.stubEnv("PATH", source);
    vi.stubEnv("XDG_CONFIG_HOME", config);

    await installDesktopRuntime(home, source, "1.0.0");

    expect(
      await readFile(join(config, "fish", "config.fish"), "utf8"),
    ).toContain('fish_add_path "$HOME/.local/bin"');
  });

  it("puts the login shell PATH ahead of the inherited one and ignores shell startup output", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rebase-login-shell-"));
    directories.add(directory);
    const shell = join(directory, "shell");
    await writeFile(
      shell,
      '#!/bin/sh\necho "Welcome back"\nPATH=/opt/homebrew/bin:/usr/bin exec /bin/sh -c "$2"\n',
    );
    await chmod(shell, 0o755);

    const path = await loginShellPath(shell, "/usr/bin:/bin");

    expect(path).toBe("/opt/homebrew/bin:/usr/bin:/bin");
  });

  it("keeps the inherited PATH when the login shell cannot start", async () => {
    const path = await loginShellPath("/missing/shell", "/usr/bin:/bin");

    expect(path).toBe("/usr/bin:/bin");
  });
});

describe("desktop command", () => {
  it("can start the server even when the command directory is blocked", async () => {
    const home = await mkdtemp(join(tmpdir(), "rebase desktop "));
    directories.add(home);
    const source = join(home, "app");
    const parent = join(
      home,
      process.platform === "win32" ? ".rebase" : ".local",
    );
    await mkdir(source);
    await writeFile(join(source, "runtime.js"), "server");
    await mkdir(parent);
    await writeFile(join(parent, "bin"), "blocked");
    vi.stubEnv("PATH", join(parent, "bin"));

    const launch = await installDesktopRuntime(home, source, "1.0.0");
    expect(await readFile(launch.arguments[0], "utf8")).toBe("server");
  });

  it.each(["desktop", "standalone"])(
    "keeps the standalone launcher when %s is installed first",
    async (first) => {
      const home = await mkdtemp(join(tmpdir(), "rebase desktop șț "));
      directories.add(home);
      const windows = process.platform === "win32";
      const bin = join(home, windows ? ".rebase" : ".local", "bin");
      const launcher = join(bin, windows ? "rebase.cmd" : "rebase");
      vi.stubEnv("PATH", bin);
      const source = join(home, "app");
      await mkdir(source);
      await writeFile(join(source, "runtime.js"), "first");
      await mkdir(bin, { recursive: true });
      let previous: string | undefined;
      if (first === "desktop") {
        const installed = await installDesktopRuntime(home, source, "1.0.0");
        previous = installed.arguments[0];
        expect(await readFile(previous, "utf8")).toBe("first");
        expect(await readFile(launcher, "utf8")).toContain("desktop");
      }
      await writeFile(launcher, "standalone");
      await writeFile(join(source, "runtime.js"), "second");
      const updated = await installDesktopRuntime(home, source, "1.0.1");
      await removeTemporaryDirectory(source);
      expect(await readFile(updated.arguments[0], "utf8")).toBe("second");
      expect(await readFile(launcher, "utf8")).toBe("standalone");
      if (previous)
        await expect(readFile(previous)).rejects.toMatchObject({
          code: "ENOENT",
        });
    },
  );
});
