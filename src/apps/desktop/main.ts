import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import electronUpdater, { type AppUpdater } from "electron-updater";
import {
  type DesktopUpdateSnapshot,
  ReleaseChannel,
} from "#contracts/desktop-updates/desktop-updates.contract.ts";
import {
  connectDesktop,
  type DesktopRenderer,
  type DesktopWindowOptions,
} from "#desktop/app/desktop-application.ts";
import { installDesktopRuntime } from "#desktop/app/desktop-runtime.ts";
import { createApplicationUpdateSettingsStore } from "#desktop/features/application-updates/application-update-settings-store.ts";
import {
  type ApplicationUpdater,
  createApplicationUpdater,
  updatesItself,
} from "#desktop/features/application-updates/application-updater.ts";
import { registerRepositoryFilesystemIpc } from "#desktop/features/repository-filesystem-ipc.ts";
import {
  applicationUpdaterIpc,
  desktopApplicationIpc,
} from "#desktop/ipc-channels.ts";
import {
  createTrustedIpcHandler,
  isExternalPullRequestLink,
  isTrustedRendererLocation,
  licenseSourceLinks,
  type TrustedIpcHandler,
} from "#desktop/platform/renderer-trust.ts";

const desktopIconPath = fileURLToPath(
  new URL("./assets/icon.png", import.meta.url),
);
const dockIconPath = fileURLToPath(
  new URL("./assets/icon-mac.png", import.meta.url),
);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => app.exit(0));
}

void start().catch(reportStartupFailure);

async function start() {
  await app.whenReady();
  app.dock?.setIcon(dockIconPath);
  const applicationUpdater = updatesItself({
    appImage: process.env.APPIMAGE,
    appImageMount: realDirectory(process.env.APPDIR),
    executable: process.execPath,
    packaged: app.isPackaged,
    platform: process.platform,
  })
    ? await createUpdater()
    : undefined;
  const runtime = app.isPackaged
    ? join(process.resourcesPath, "runtime")
    : fileURLToPath(new URL("../runtime", import.meta.url));
  const launch = app.isPackaged
    ? await installDesktopRuntime(homedir(), runtime, app.getVersion())
    : { command: "node", arguments: [join(runtime, "runtime.js")] };
  const renderer = resolveRenderer(process.argv, runtime, app.isPackaged);
  const trusted = createTrustedIpcHandler(renderer);
  if (applicationUpdater !== undefined) {
    registerApplicationUpdaterIpc(applicationUpdater, trusted);
  }
  registerRepositoryFilesystemIpc(trusted);
  const activate = async () => {
    const options = await connectDesktop(launch, renderer);
    await openWindow(options, trusted, applicationUpdater !== undefined);
  };
  await activate();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0)
      void activate().catch(reportStartupFailure);
  });
  void applicationUpdater?.start();
}

function realDirectory(path: string | undefined) {
  if (path === undefined) return undefined;
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

async function createUpdater() {
  const updateSettings = createApplicationUpdateSettingsStore(
    join(app.getPath("userData"), "update-settings.json"),
  );
  return createApplicationUpdater(getAutoUpdater(), {
    saveSettings: updateSettings.write,
    settings: await updateSettings.read(),
  });
}

function getAutoUpdater(): AppUpdater {
  return electronUpdater.autoUpdater;
}

async function openWindow(
  options: DesktopWindowOptions,
  trusted: TrustedIpcHandler,
  appUpdates: boolean,
) {
  const window = new BrowserWindow({
    backgroundColor: "#000000",
    height: 800,
    icon: desktopIconPath,
    show: false,
    webPreferences: {
      additionalArguments: [
        `--rebase-environment-origin=${options.environmentOrigin}`,
        ...(appUpdates ? ["--rebase-app-updates"] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      sandbox: true,
    },
    width: 1200,
  });

  registerEnvironmentCredentialIpc(window, options, trusted);
  preventUntrustedNavigation(window, options.renderer);
  const licenseLinks = await licenseSourceLinks(options.renderer);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalPullRequestLink(url) || licenseLinks.has(url))
      void shell.openExternal(url);
    return { action: "deny" };
  });
  window.once("ready-to-show", () => window.show());

  try {
    if (options.renderer.type === "url") {
      await window.loadURL(options.renderer.url);
    } else {
      await window.loadFile(options.renderer.path);
    }
  } catch (error) {
    window.destroy();
    throw error;
  }
}

function registerEnvironmentCredentialIpc(
  window: BrowserWindow,
  options: DesktopWindowOptions,
  trusted: TrustedIpcHandler,
) {
  window.webContents.ipc.handle(
    desktopApplicationIpc.getEnvironmentCredential,
    trusted(() => options.credential),
  );
}

function preventUntrustedNavigation(
  window: BrowserWindow,
  renderer: DesktopRenderer,
) {
  const guardNavigation = (event: Electron.Event, target: string) => {
    if (!isTrustedRendererLocation(renderer, target)) event.preventDefault();
  };
  window.webContents.on("will-navigate", guardNavigation);
  window.webContents.on("will-redirect", guardNavigation);
}

function resolveRenderer(
  arguments_: readonly string[],
  runtime: string,
  packaged: boolean,
): DesktopRenderer {
  const rendererUrl = arguments_
    .find((argument) => argument.startsWith("--renderer-url="))
    ?.slice("--renderer-url=".length);

  if (rendererUrl !== undefined && !packaged) {
    return { type: "url", url: new URL(rendererUrl).href };
  }

  return {
    type: "file",
    path: join(runtime, "web", "index.html"),
  };
}

function reportStartupFailure(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
  dialog.showErrorBox("Rebase could not start", message);
  app.quit();
}

function registerApplicationUpdaterIpc(
  updater: ApplicationUpdater,
  trusted: TrustedIpcHandler,
) {
  ipcMain.handle(
    applicationUpdaterIpc.snapshot,
    trusted(() => updater.getSnapshot()),
  );
  ipcMain.handle(
    applicationUpdaterIpc.check,
    trusted(() => updater.checkForUpdates()),
  );
  ipcMain.handle(
    applicationUpdaterIpc.install,
    trusted(() => updater.installUpdate()),
  );
  ipcMain.handle(
    applicationUpdaterIpc.selectReleaseChannel,
    trusted((_event, value: unknown) =>
      updater.selectReleaseChannel(ReleaseChannel.parse(value)),
    ),
  );
  ipcMain.handle(
    applicationUpdaterIpc.setCheckAutomatically,
    trusted((_event, value: unknown) => {
      if (typeof value !== "boolean") {
        throw new TypeError("checkAutomatically must be a boolean.");
      }
      return updater.setCheckAutomatically(value);
    }),
  );

  return updater.subscribe(sendSnapshot);
}

function sendSnapshot(snapshot: DesktopUpdateSnapshot) {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(applicationUpdaterIpc.snapshotChanged, snapshot);
  }
}
