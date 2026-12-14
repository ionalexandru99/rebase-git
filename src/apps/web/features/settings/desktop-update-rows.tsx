import { useEffect, useState } from "react";
import {
  type DesktopUpdateSnapshot,
  type DesktopUpdates,
  type ReleaseChannel,
  releaseChannels as releaseChannelValues,
} from "#contracts/desktop-updates/desktop-updates.contract.ts";
import { ConfirmDialog } from "#web/components/ui/alert-dialog.tsx";
import { Button } from "#web/components/ui/button.tsx";
import { SettingsRow } from "#web/components/ui/settings-layout.tsx";
import { SettingsSelect } from "#web/components/ui/settings-select.tsx";
import { Switch } from "#web/components/ui/switch.tsx";
import {
  type ErrorAction,
  useErrorToast,
} from "#web/features/notifications/notifications.tsx";

const releaseChannelLabels: Record<ReleaseChannel, string> = {
  nightly: "Nightly",
  stable: "Stable",
};
const releaseChannels = releaseChannelValues.map((value) => ({
  label: releaseChannelLabels[value],
  value,
}));

const unavailableSnapshot: DesktopUpdateSnapshot = {
  settings: {
    checkAutomatically: false,
    releaseChannel: "stable",
  },
  status: { _tag: "Unavailable" },
};

export function DesktopUpdateRows({
  desktopUpdates,
  productVersion,
}: {
  readonly desktopUpdates: DesktopUpdates;
  readonly productVersion: string;
}) {
  const { snapshot: updateSnapshot, loadError: updateLoadError } =
    useDesktopUpdateSnapshot(desktopUpdates);
  const snapshot = updateSnapshot ?? unavailableSnapshot;
  const errorToast = useErrorToast();
  const [settingsPending, setSettingsPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const desktopReady =
    updateSnapshot !== undefined && updateLoadError === undefined;
  const checking =
    snapshot.status._tag === "Checking" ||
    snapshot.status._tag === "Downloading";
  const channelLocked = checking || snapshot.status._tag === "Ready";
  const canCheck =
    desktopReady &&
    !settingsPending &&
    (snapshot.status._tag === "Idle" ||
      snapshot.status._tag === "UpToDate" ||
      snapshot.status._tag === "Error");
  const canInstall = desktopReady && !settingsPending;

  const changeSetting = async (action: () => Promise<void>) => {
    setSettingsPending(true);
    try {
      await action();
    } catch {
      errorToast.show("saveUpdateSettings");
    }
    setSettingsPending(false);
  };

  const runAction = async (
    action: () => Promise<void>,
    failure: ErrorAction,
  ) => {
    try {
      await action();
    } catch {
      errorToast.show(failure);
    }
  };

  return (
    <>
      <SettingsRow
        description={updateDescription(snapshot, desktopReady, updateLoadError)}
        descriptionId="updates-description"
        liveDescription
        title="Version"
        value={productVersion}
      >
        {snapshot.status._tag === "Ready" ? (
          <>
            <Button
              aria-describedby="updates-description"
              aria-haspopup="dialog"
              disabled={!canInstall}
              onClick={() => setConfirming(true)}
              size="sm"
            >
              Restart to update…
            </Button>
            <ConfirmDialog
              open={confirming}
              title={`Restart Rebase to install ${snapshot.status.version}?`}
              description="Restarting may interrupt Git operations started in this window."
              action="Restart and install"
              variant="default"
              cancelLabel="Later"
              onClose={() => setConfirming(false)}
              onConfirm={() =>
                void runAction(
                  () => desktopUpdates.installUpdate(),
                  "installUpdate",
                )
              }
            />
          </>
        ) : (
          <Button
            aria-describedby="updates-description"
            disabled={!canCheck}
            onClick={() => {
              void runAction(
                () => desktopUpdates.checkForUpdates(),
                "checkUpdates",
              );
            }}
            size="sm"
            variant="outline"
          >
            {checkButtonLabel(snapshot)}
          </Button>
        )}
      </SettingsRow>
      <SettingsRow title="Release channel">
        <SettingsSelect
          disabled={!desktopReady || settingsPending || channelLocked}
          label="Release channel"
          onValueChange={(value) => {
            void changeSetting(() =>
              desktopUpdates.selectReleaseChannel(value),
            );
          }}
          options={releaseChannels}
          value={snapshot.settings.releaseChannel}
        />
      </SettingsRow>
      <SettingsRow
        title="Check automatically"
        description="Automatic and manual checks download available updates. You choose when to restart."
        descriptionId="automatic-updates-description"
      >
        <Switch
          aria-label="Check automatically"
          aria-describedby="automatic-updates-description"
          checked={snapshot.settings.checkAutomatically}
          disabled={!desktopReady || settingsPending}
          onCheckedChange={(checked) => {
            void changeSetting(() =>
              desktopUpdates.setCheckAutomatically(checked),
            );
          }}
        />
      </SettingsRow>
    </>
  );
}

function checkButtonLabel(snapshot: DesktopUpdateSnapshot) {
  if (snapshot.status._tag === "Checking") return "Checking…";
  if (snapshot.status._tag === "Downloading") {
    return `Downloading ${snapshot.status.percent}%`;
  }
  if (snapshot.status._tag === "UpToDate" || snapshot.status._tag === "Error") {
    return "Check again";
  }
  return "Check for updates";
}

function updateDescription(
  snapshot: DesktopUpdateSnapshot,
  desktopReady: boolean,
  loadError: string | undefined,
) {
  if (loadError !== undefined) return loadError;
  if (!desktopReady) return "";

  switch (snapshot.status._tag) {
    case "Checking":
      return "Checking the selected release channel.";
    case "Downloading":
      return `Downloading version ${snapshot.status.version}.`;
    case "Ready":
      return `Version ${snapshot.status.version} is ready to install.`;
    case "UpToDate":
      return "This is the latest version on the selected channel.";
    case "Error":
      return `The update check failed. ${snapshot.status.message}`;
    case "Unavailable":
      return "Updates are unavailable for this installation.";
    case "Idle":
      return "";
  }
}

function useDesktopUpdateSnapshot(desktopUpdates: DesktopUpdates) {
  const [snapshot, setSnapshot] = useState<DesktopUpdateSnapshot>();
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    let active = true;
    let receivedSubscriptionSnapshot = false;
    setLoadError(undefined);
    const unsubscribe = desktopUpdates.subscribe((snapshot) => {
      if (active) {
        receivedSubscriptionSnapshot = true;
        setLoadError(undefined);
        setSnapshot(snapshot);
      }
    });
    void desktopUpdates
      .getSnapshot()
      .then((snapshot) => {
        if (active && !receivedSubscriptionSnapshot) {
          setLoadError(undefined);
          setSnapshot(snapshot);
        }
      })
      .catch((error: unknown) => {
        if (active && !receivedSubscriptionSnapshot) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Update settings could not be loaded.",
          );
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktopUpdates]);
  return { snapshot, loadError };
}
