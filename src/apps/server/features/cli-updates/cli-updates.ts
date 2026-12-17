import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gt, valid } from "semver";
import { z } from "zod";
import { CliUpdatesApi } from "#contracts/cli-updates/cli-updates.contract.ts";
import { route } from "#server/adapters/environment-transport/environment-routes.ts";

export function cliUpdatesFeature(runtimeDirectory: string, current: string) {
  return {
    routes: [
      route(CliUpdatesApi.available, async (_, { signal }) => {
        if (
          !(await installedVersionDirectory(join(runtimeDirectory, "versions")))
        )
          return null;
        const latest = await latestVersion(current, signal).catch(
          () => undefined,
        );
        return latest && gt(latest, current) ? { version: latest } : null;
      }),
    ],
  };
}

export async function installedVersionDirectory(versions: string) {
  const directory = dirname(process.execPath);
  try {
    return (await realpath(dirname(directory))) === (await realpath(versions))
      ? directory
      : undefined;
  } catch {
    return undefined;
  }
}

export function releasesUrl() {
  return (
    process.env.REBASE_RELEASE_BASE_URL ??
    "https://github.com/Ion-Alexandru-Cristian-PFA/rebase-git/releases"
  );
}

export async function latestVersion(current: string, request?: AbortSignal) {
  const timeout = AbortSignal.timeout(30_000);
  const signal = request ? AbortSignal.any([request, timeout]) : timeout;
  if (current.includes("-nightly.")) {
    const url = process.env.REBASE_RELEASE_BASE_URL
      ? `${releasesUrl()}/dist-tags`
      : "https://registry.npmjs.org/-/package/rebase-git/dist-tags";
    const response = await fetch(url, { signal });
    if (response.ok) {
      const { nightly } = z
        .object({ nightly: z.string() })
        .parse(await response.json());
      if (valid(nightly) && nightly.includes("-nightly.")) return nightly;
    }
    throw new Error("Could not find the latest nightly.");
  }
  const response = await fetch(`${releasesUrl()}/latest`, {
    redirect: "manual",
    signal,
  });
  const tag = response.headers.get("location")?.match(/\/tag\/v([^/]+)$/)?.[1];
  if (!tag || !valid(tag)) {
    throw new Error(
      `Could not find the latest release: HTTP ${response.status}.`,
    );
  }
  return tag;
}
