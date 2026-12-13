import { execFile } from "node:child_process";
import { homedir } from "node:os";
import {
  EnvironmentPairingExchanged,
  type ExchangeEnvironmentPairing,
  environmentPairingExchangePath,
} from "#contracts/environment-authorization/environment-authorization.contract.ts";
import {
  openServer,
  type ServerLaunch,
} from "#server/cli/background-server.ts";

export type DesktopRenderer =
  | { readonly type: "file"; readonly path: string }
  | { readonly type: "url"; readonly url: string };

export interface DesktopWindowOptions {
  readonly environmentOrigin: string;
  readonly credential: string;
  readonly renderer: DesktopRenderer;
}

export async function connectDesktop(
  launch: ServerLaunch,
  renderer: DesktopRenderer,
): Promise<DesktopWindowOptions> {
  const { origin, pairingUrl } = await openServer(
    homedir(),
    await serverLaunch(launch),
    { client: "desktop" },
  );
  const { credential } = await exchangeEnvironmentPairing(origin, {
    label: "Rebase desktop",
    pairingMaterial: new URL(pairingUrl).hash.slice(1),
  });
  return { environmentOrigin: origin, credential, renderer };
}

export async function exchangeEnvironmentPairing(
  origin: string,
  exchange: ExchangeEnvironmentPairing,
) {
  const response = await fetch(
    new URL(environmentPairingExchangePath, origin),
    {
      body: JSON.stringify(exchange),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );
  if (!response.ok)
    throw new Error(
      `The Environment refused pairing (${response.status}): ${await response.text()}`,
    );
  return EnvironmentPairingExchanged.parse(await response.json());
}

async function serverLaunch(launch: ServerLaunch): Promise<ServerLaunch> {
  if (process.platform === "linux") {
    const closeChromiumDescriptors = `for path in /proc/self/fd/*; do
        fd=\${path##*/}
        if ((fd >= 4)); then exec {fd}>&-; fi
      done
      exec "$@"`;
    return {
      command: "/bin/bash",
      arguments: [
        "-c",
        closeChromiumDescriptors,
        "--",
        launch.command,
        ...launch.arguments,
      ],
    };
  }
  if (process.platform !== "darwin") return launch;
  const PATH = await loginShellPath(
    process.env.SHELL ?? "/bin/zsh",
    process.env.PATH,
  );
  return { ...launch, env: { PATH } };
}

const loginShellPathMarker = "__REBASE_LOGIN_SHELL_PATH__";

export function loginShellPath(
  shell: string,
  inheritedPath: string | undefined,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const probe = execFile(
      shell,
      [
        "-ilc",
        `printf '${loginShellPathMarker}%s${loginShellPathMarker}' "$PATH"`,
      ],
      { encoding: "utf8", killSignal: "SIGKILL", timeout: 5_000 },
      (_error, stdout) => {
        const [, shellPath] = stdout.split(loginShellPathMarker);
        const entries = [shellPath, inheritedPath].flatMap(
          (path) => path?.split(":") ?? [],
        );
        const path = [...new Set(entries.filter(Boolean))].join(":");
        resolve(path || undefined);
      },
    );
    probe.stdin?.end();
  });
}
