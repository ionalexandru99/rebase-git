import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type {
  DesktopUpdateSnapshot,
  DesktopUpdates,
} from "#contracts/desktop-updates/desktop-updates.contract.ts";
import { cliUpdate, fakeRequests } from "#tests-support/fake-requests.ts";
import { desktopUpdates } from "#tests-support/fixtures.ts";
import { render } from "#tests-support/render.tsx";
import { SettingsPanel } from "#web/features/settings/settings-panel.tsx";
import type { SettingsSectionId } from "#web/features/settings/settings-sections.ts";

describe("settings panel", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows only the version in the browser and navigates settings", async () => {
    const closeSettings = vi.fn();
    await renderSettings(closeSettings);

    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect
      .element(page.getByRole("heading", { level: 1, name: "General" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("heading", { level: 3, name: "Version" }))
      .toBeVisible();
    await expect.element(page.getByText("0.0.2-test")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Check for updates" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("combobox", { name: "Release channel" }))
      .not.toBeInTheDocument();

    const search = settings.getByRole("textbox", { name: "Search settings" });
    await search.fill("history");
    await expect
      .element(settings.getByRole("button", { name: "General", exact: true }))
      .not.toBeInTheDocument();
    await search.clear();

    await settings.getByRole("button", { name: "History storage" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "History storage" }))
      .toBeVisible();
    await settings
      .getByRole("button", { name: "General", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "General" }))
      .toBeVisible();

    await settings.getByRole("button", { name: "Back" }).click();
    expect(closeSettings).toHaveBeenCalledOnce();
  });

  it("shows a newer CLI version and copies the terminal command", async () => {
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await renderSettings(vi.fn(), undefined, "0.0.3");

    await expect.element(page.getByText("0.0.3 available")).toBeVisible();
    await page.getByRole("button", { name: "Copy rebase update" }).click();
    expect(copy).toHaveBeenCalledWith("rebase update");
  });

  it("opens licenses from General and keeps General selected", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json([]));
    await renderSettings(vi.fn());
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect
      .element(settings.getByRole("button", { name: "Licenses" }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "View licenses" }).click();

    await expect
      .element(page.getByRole("heading", { level: 1, name: "Licenses" }))
      .toBeVisible();
    await expect
      .element(settings.getByRole("button", { name: "General", exact: true }))
      .toHaveAttribute("aria-current", "page");
  });

  it("shows a failed update check as a notification and keeps the update state", async () => {
    await renderSettings(
      vi.fn(),
      desktopUpdates({
        checkForUpdates: async () => {
          throw new Error("net::ERR_INTERNET_DISCONNECTED");
        },
      }),
    );

    await page.getByRole("button", { name: "Check for updates" }).click();

    await expect
      .element(page.getByText("Couldn't check for updates"))
      .toBeVisible();
    expect(
      page.getByText("net::ERR_INTERNET_DISCONNECTED").elements(),
    ).toHaveLength(0);
  });

  it("keeps a downloaded update ready until the user confirms a restart", async () => {
    const installUpdate = vi.fn(async () => {});
    let publish: (snapshot: DesktopUpdateSnapshot) => void = () => {};
    await renderSettings(
      vi.fn(),
      desktopUpdates({
        installUpdate,
        subscribe: (listener) => {
          publish = listener;
          return () => {};
        },
      }),
    );
    await expect
      .element(page.getByRole("button", { name: "Check for updates" }))
      .toBeEnabled();
    const restart = page.getByRole("button", { name: "Restart to update…" });
    expect(restart.elements()).toHaveLength(0);
    await expect
      .element(page.getByRole("switch", { name: "Check automatically" }))
      .toHaveAccessibleDescription(/Automatic and manual checks download/);

    publish({
      settings: { checkAutomatically: true, releaseChannel: "stable" },
      status: { _tag: "Ready", version: "0.0.3" },
    });

    await expect
      .element(restart)
      .toHaveAccessibleDescription("Version 0.0.3 is ready to install.");
    await restart.click();
    const dialog = page.getByRole("alertdialog", {
      name: "Restart Rebase to install 0.0.3?",
    });
    const later = dialog.getByRole("button", { name: "Later" });
    await expect.element(later).toHaveFocus();
    await later.click();
    await expect.element(restart).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(later).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(restart).toHaveFocus();
    expect(installUpdate).not.toHaveBeenCalled();

    await restart.click();
    await dialog.getByRole("button", { name: "Restart and install" }).click();
    expect(installUpdate).toHaveBeenCalledOnce();
  });

  it("switches between light, dark and the system theme", async () => {
    await renderSettings(vi.fn());
    const theme = page.getByRole("combobox", { name: "Theme" });
    const root = document.documentElement;
    await expect.element(theme).toHaveTextContent("System");

    await theme.click();
    await page.getByRole("option", { name: "Dark" }).click();
    await expect.poll(() => root.classList.contains("dark")).toBe(true);

    await theme.click();
    await page.getByRole("option", { name: "Light" }).click();
    await expect.poll(() => root.classList.contains("dark")).toBe(false);

    await theme.click();
    await page.getByRole("option", { name: "System" }).click();
    await expect
      .poll(() => root.classList.contains("dark"))
      .toBe(matchMedia("(prefers-color-scheme: dark)").matches);
  });

  it("keeps settings content inside a narrow viewport", async () => {
    await page.viewport(640, 720);
    const version = "0.0.3-nightly.20261213.220";
    await renderSettings(vi.fn(), undefined, version);
    const badge = page.getByText(`${version} available`);
    await expect.element(badge).toBeVisible();
    expect(badge.element().scrollHeight).toBe(badge.element().clientHeight);

    const content = page
      .getByRole("main", { name: "Settings content" })
      .element();

    expect(content.scrollWidth).toBe(content.clientWidth);
  });
});

async function renderSettings(
  closeSettings: () => void,
  updates?: DesktopUpdates,
  availableVersion?: string,
) {
  return render(
    <ControlledSettings closeSettings={closeSettings} updates={updates} />,
    { environment: { requests: fakeRequests(cliUpdate(availableVersion)) } },
  );
}

function ControlledSettings({
  closeSettings,
  updates,
}: {
  readonly closeSettings: () => void;
  readonly updates: DesktopUpdates | undefined;
}) {
  const [section, setSection] = useState<SettingsSectionId>("general");
  return (
    <SettingsPanel
      closeSettings={closeSettings}
      desktopUpdates={updates}
      productVersion="0.0.2-test"
      section={section}
      selectSection={setSection}
    />
  );
}
