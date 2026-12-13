import { IconCopy } from "@tabler/icons-react";
import type { JSX } from "react";
import { CliUpdatesApi } from "#contracts/cli-updates/cli-updates.contract.ts";
import type { DesktopUpdates } from "#contracts/desktop-updates/desktop-updates.contract.ts";
import { Button, buttonVariants } from "#web/components/ui/button.tsx";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "#web/components/ui/settings-layout.tsx";
import { SettingsSelect } from "#web/components/ui/settings-select.tsx";
import { CopyPill } from "#web/features/clipboard/copy-pill.tsx";
import { DesktopUpdateRows } from "#web/features/settings/desktop-update-rows.tsx";
import {
  saveThemePreference,
  type ThemePreference,
  themePreferences,
  useThemePreference,
} from "#web/features/theme/theme.ts";
import { useEnvironmentQuery } from "#web/platform/query/environment-query.ts";

const themeLabels: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};
const themeOptions = themePreferences.map((value) => ({
  label: themeLabels[value],
  value,
}));

export function GeneralSettings({
  desktopUpdates,
  productVersion,
  selectSection,
}: {
  readonly desktopUpdates: DesktopUpdates | undefined;
  readonly productVersion: string;
  readonly selectSection: (section: "licenses" | "diagnostics") => void;
}): JSX.Element {
  const themePreference = useThemePreference();
  return (
    <SettingsPage title="General">
      <SettingsSection title="Appearance">
        <SettingsRow title="Theme">
          <SettingsSelect
            label="Theme"
            onValueChange={saveThemePreference}
            options={themeOptions}
            value={themePreference}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Rebase">
        {desktopUpdates === undefined ? (
          <CliVersionRow productVersion={productVersion} />
        ) : (
          <DesktopUpdateRows
            desktopUpdates={desktopUpdates}
            productVersion={productVersion}
          />
        )}
      </SettingsSection>
      <SettingsSection title="Diagnostics">
        <SettingsRow title="Open source licenses">
          <Button
            onClick={() => selectSection("licenses")}
            size="sm"
            variant="outline"
          >
            View licenses
          </Button>
        </SettingsRow>
        <SettingsRow title="Processes and errors">
          <Button
            onClick={() => selectSection("diagnostics")}
            size="sm"
            variant="outline"
          >
            View diagnostics
          </Button>
        </SettingsRow>
      </SettingsSection>
    </SettingsPage>
  );
}

function CliVersionRow({
  productVersion,
}: {
  readonly productVersion: string;
}) {
  const update = useEnvironmentQuery(CliUpdatesApi.available, undefined, {
    changes: "none",
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  if (!update.data || update.isError)
    return <SettingsRow title="Version" value={productVersion} />;

  const command = "rebase update";
  return (
    <SettingsRow
      title="Version"
      value={productVersion}
      badge={`${update.data.version} available`}
    >
      <CopyPill
        value={command}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <code>{command}</code>
        <IconCopy
          aria-hidden="true"
          className="size-3.5 text-muted-foreground"
        />
      </CopyPill>
    </SettingsRow>
  );
}
