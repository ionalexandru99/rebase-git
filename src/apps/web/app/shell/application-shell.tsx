import {
  type JSX,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { RepositoryFilesystemHost } from "#contracts/desktop-host/desktop-host.contract.ts";
import type { DesktopUpdates } from "#contracts/desktop-updates/desktop-updates.contract.ts";
import { RepositoryCatalogApi } from "#contracts/repository-catalog/repository-catalog.contract.ts";
import type {
  LocalEnvironmentSession,
  LocalEnvironmentSessionState,
} from "#web/app/environment/local-environment-session.ts";
import { ApplicationLayout } from "#web/app/shell/application-layout.tsx";
import { environmentSessionPresentation } from "#web/app/shell/environment-session-presentation.ts";
import { RepositorySelectionProvider } from "#web/app/shell/repository-selection-provider.tsx";
import {
  type Navigate,
  type Navigation,
  useNavigation,
} from "#web/app/shell/use-navigation.ts";
import { RepositoryWorkspace } from "#web/app/workspace/repository-workspace.tsx";
import {
  NotificationsProvider,
  useErrorToast,
} from "#web/features/notifications/notifications.tsx";
import { OpenProjectScreen } from "#web/features/open-project/open-project-screen.tsx";
import {
  type OpenRepository,
  ProjectsSidebar,
} from "#web/features/project-navigation/projects-sidebar.tsx";
import {
  catalogWith,
  useCatalogRepository,
} from "#web/features/repository-catalog/use-repository-catalog.ts";
import { repositorySelectionError } from "#web/features/repository-folder-picker/repository-folder-picker-state.ts";
import { useRepositoryHistory } from "#web/features/repository-history/repository-history.ts";
import { RepositorySettingsPage } from "#web/features/repository-settings/repository-settings-page.tsx";
import { SettingsPanel } from "#web/features/settings/settings-panel.tsx";
import { WorkspacePanel } from "#web/features/workspace-panel/workspace-panel.tsx";
import {
  unavailableRequests,
  unavailableSubscriptions,
} from "#web/platform/environment/environment-connection.ts";
import {
  EnvironmentProvider,
  useEnvironment,
} from "#web/platform/query/environment-context.tsx";
import { useCommand } from "#web/platform/query/use-command.ts";
import { useStore } from "#web/platform/store/use-store.ts";

interface ApplicationShellProps {
  readonly desktopUpdates: DesktopUpdates | undefined;
  readonly productVersion: string;
  readonly repositoryFilesystem: RepositoryFilesystemHost | undefined;
}

export function ApplicationShell({
  session,
  ...props
}: ApplicationShellProps & {
  readonly session: LocalEnvironmentSession;
}): JSX.Element {
  const state = useStore(session);
  const environmentId = useRetainedEnvironmentId(state);
  const connected = state._tag === "Connected";
  const requests = connected ? state.requests : unavailableRequests;
  const subscribe = connected ? state.subscribe : unavailableSubscriptions;
  const readable = connected;
  const writable = connected;
  const status = environmentSessionPresentation(state);
  const environment = {
    environmentId,
    requests,
    subscribe,
    connected,
    readable,
    writable,
    status,
  };
  return (
    <EnvironmentProvider environment={environment}>
      <Shell
        key={environmentId}
        {...props}
        initialRepositoryPath={
          connected ? session.initialRepositoryPath : undefined
        }
      />
    </EnvironmentProvider>
  );
}

function Shell({
  desktopUpdates,
  productVersion,
  repositoryFilesystem,
  initialRepositoryPath,
}: ApplicationShellProps & {
  readonly initialRepositoryPath: string | undefined;
}): JSX.Element {
  const { navigation, navigate } = useNavigation();
  const { openRepository, showRepository } = useRepositoryOpening(navigate);
  const repositorySettingsId = useCatalogRepository(
    navigation.repositorySettingsId,
  )?.id;
  const showRepositorySettings = (repositoryId: string | undefined) =>
    navigate({ type: "show-repository-settings", repositoryId });
  const openGitSettings = () =>
    navigate({ type: "show-settings", section: "source-control" });
  const openNotifiedRepository = (repositoryId: string) => {
    const repository = navigation.openRepositories.find(
      ({ id }) => id === repositoryId,
    );
    if (repository !== undefined) openRepository(repository);
  };
  return (
    <NotificationsProvider
      currentRepositoryId={
        navigation.workspaceView === "repository"
          ? navigation.selectedRepositoryId
          : undefined
      }
      openGitSettings={openGitSettings}
      openRepository={openNotifiedRepository}
      repositories={navigation.openRepositories}
    >
      <InitialRepository path={initialRepositoryPath} show={showRepository} />
      <RepositorySelectionProvider navigation={navigation} navigate={navigate}>
        <PanelSessions
          navigation={navigation}
          visible={
            navigation.settingsSection === undefined &&
            repositorySettingsId === undefined
          }
        >
          <ApplicationLayout
            onSidebarCollapsedChange={(collapsed) =>
              navigate({ type: "collapse-sidebar", collapsed })
            }
            sidebar={(panel) => (
              <ProjectsSidebar
                closeRepository={({ id }) =>
                  navigate({ type: "close-repository", repositoryId: id })
                }
                collapse={panel.collapse}
                expand={panel.expand}
                navigation={navigation}
                openProject={() => navigate({ type: "show-open-project" })}
                openSettings={() =>
                  navigate({ type: "show-settings", section: "general" })
                }
                openRepositorySettings={({ id }) => showRepositorySettings(id)}
                selectRepository={openRepository}
              />
            )}
            repositorySettings={
              repositorySettingsId === undefined ? undefined : (
                <RepositorySettingsView
                  repositoryId={repositorySettingsId}
                  onClose={() => showRepositorySettings(undefined)}
                  reveal={
                    repositoryFilesystem === undefined
                      ? undefined
                      : (path) => repositoryFilesystem.revealRepository(path)
                  }
                  onRemoved={() =>
                    navigate({
                      type: "close-repository",
                      repositoryId: repositorySettingsId,
                    })
                  }
                />
              )
            }
            settings={
              navigation.settingsSection === undefined ? undefined : (
                <SettingsPanel
                  closeSettings={() =>
                    navigate({ type: "show-settings", section: undefined })
                  }
                  section={navigation.settingsSection}
                  selectSection={(section) =>
                    navigate({ type: "show-settings", section })
                  }
                  desktopUpdates={desktopUpdates}
                  productVersion={productVersion}
                />
              )
            }
          >
            {navigation.workspaceView === "open-project" ? (
              <OpenProjectScreen
                key={navigation.openProjectRequest}
                onOpenRepository={openRepository}
                onRepositoryRemembered={showRepository}
                onRepositoryAdded={(repository) =>
                  navigate({ type: "add-repository", repository })
                }
                onOpenSettings={showRepositorySettings}
              />
            ) : (
              <RepositoryWorkspace />
            )}
          </ApplicationLayout>
        </PanelSessions>
      </RepositorySelectionProvider>
    </NotificationsProvider>
  );
}

function InitialRepository({
  path,
  show,
}: {
  readonly path: string | undefined;
  readonly show: (repository: OpenRepository) => void;
}) {
  const toast = useErrorToast();
  const opened = useRef(false);
  const remember = useCommand(RepositoryCatalogApi.remember, {
    answers: catalogWith,
  });
  const open = useEffectEvent(async (path: string) => {
    const result = await remember.run({ path });
    if (result._tag === "Ok") show(result.value);
    else {
      const problem = repositorySelectionError(result);
      if (problem) toast.show("openRepository", problem);
      else toast.failure("openRepository", result);
    }
  });
  useEffect(() => {
    if (path === undefined || opened.current) return;
    opened.current = true;
    void open(path);
  }, [path]);
  return null;
}

function useRepositoryOpening(navigate: Navigate) {
  const { status } = useEnvironment();
  const { run: recordOpened } = useCommand(RepositoryCatalogApi.recordOpened, {
    answers: catalogWith,
  });
  const available = status.availability === "available";
  const showRepository = (repository: OpenRepository) =>
    navigate({ type: "open-repository", repository });
  const openRepository = (
    repository: OpenRepository,
    worktreePath?: string,
  ) => {
    if (worktreePath !== undefined)
      navigate({
        type: "switch-worktree",
        repositoryId: repository.id,
        worktreePath,
      });
    showRepository(repository);
    if (available) void recordOpened({ repositoryId: repository.id });
  };
  return { openRepository, showRepository };
}

function RepositorySettingsView({
  repositoryId,
  reveal,
  onClose,
  onRemoved,
}: {
  readonly repositoryId: string;
  readonly reveal: ((path: string) => Promise<void>) | undefined;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
}) {
  const { environmentId } = useEnvironment();
  const repository = useCatalogRepository(repositoryId);
  const history = useRepositoryHistory(
    environmentId === undefined || repository === undefined
      ? undefined
      : {
          environmentId,
          repositoryId: repository.id,
          logicalRepositoryId: repository.logicalRepositoryId ?? repository.id,
        },
  );
  return (
    <RepositorySettingsPage
      key={JSON.stringify([environmentId, repositoryId])}
      repositoryId={repositoryId}
      history={history}
      reveal={reveal}
      onClose={onClose}
      onRemoved={onRemoved}
    />
  );
}

function PanelSessions({
  navigation,
  visible,
  children,
}: {
  readonly navigation: Navigation;
  readonly visible: boolean;
  readonly children: ReactNode;
}) {
  const { environmentId, connected, writable } = useEnvironment();
  const environment = { environmentId, connected, writable, visible };
  const repositoryIds = navigation.openRepositories.map(({ id }) => id);
  return (
    <WorkspacePanel.Sessions
      environment={environment}
      repositoryIds={repositoryIds}
    >
      {children}
    </WorkspacePanel.Sessions>
  );
}

function useRetainedEnvironmentId(state: LocalEnvironmentSessionState) {
  const connected =
    state._tag === "Connected" ? state.environmentId : undefined;
  const [lastConnected, setLastConnected] = useState(connected);
  if (connected !== undefined && connected !== lastConnected)
    setLastConnected(connected);
  const retained = connected ?? lastConnected;
  return state._tag === "Reconnecting"
    ? (state.environmentId ?? retained)
    : retained;
}
