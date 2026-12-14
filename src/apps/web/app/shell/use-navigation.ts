import { useEffect, useReducer } from "react";
import { z } from "zod";
import {
  RepositoryId,
  RepositoryPath,
} from "#contracts/git/git-values.contract.ts";
import type {
  OpenRepository,
  ProjectsNavigation,
} from "#web/features/project-navigation/projects-sidebar.tsx";
import { useRepositoryCatalog } from "#web/features/repository-catalog/use-repository-catalog.ts";
import type { SettingsSectionId } from "#web/features/settings/settings-sections.ts";
import { useEnvironment } from "#web/platform/query/environment-context.tsx";
import { useStoredStore } from "#web/platform/store/stored-store.ts";

const savedProjects = z.object({
  openRepositoryIds: z.array(RepositoryId),
  selectedRepositoryId: RepositoryId.optional(),
  worktreePaths: z.record(RepositoryId, RepositoryPath),
});

interface OpenProjects {
  readonly openRepositoryIds: readonly string[];
  readonly selectedRepositoryId: string | undefined;
  readonly worktreePaths: Readonly<Record<string, string>>;
}

function decodeProjects(value: unknown): OpenProjects {
  const saved = savedProjects.safeParse(value);
  if (!saved.success)
    return {
      openRepositoryIds: [],
      worktreePaths: {},
      selectedRepositoryId: undefined,
    };
  const { openRepositoryIds, selectedRepositoryId, worktreePaths } = saved.data;
  return {
    openRepositoryIds: [...new Set(openRepositoryIds)],
    selectedRepositoryId:
      selectedRepositoryId !== undefined &&
      openRepositoryIds.includes(selectedRepositoryId)
        ? selectedRepositoryId
        : undefined,
    worktreePaths,
  };
}

interface NavigationView {
  readonly sidebarCollapsed: boolean;
  readonly workspaceView: ProjectsNavigation["workspaceView"];
  readonly settingsSection: SettingsSectionId | undefined;
  readonly repositorySettingsId: string | undefined;
  readonly openProjectRequest: number;
}

interface NavigationState extends NavigationView {
  readonly projects: OpenProjects;
}

export interface Navigation extends NavigationView, ProjectsNavigation {
  readonly worktreePaths: OpenProjects["worktreePaths"];
}

export type NavigationAction =
  | { readonly type: "show-open-project" }
  | { readonly type: "open-repository"; readonly repository: OpenRepository }
  | { readonly type: "add-repository"; readonly repository: OpenRepository }
  | { readonly type: "close-repository"; readonly repositoryId: string }
  | {
      readonly type: "switch-worktree";
      readonly repositoryId: string;
      readonly worktreePath: string;
    }
  | { readonly type: "collapse-sidebar"; readonly collapsed: boolean }
  | {
      readonly type: "show-settings";
      readonly section: SettingsSectionId | undefined;
    }
  | {
      readonly type: "show-repository-settings";
      readonly repositoryId: string | undefined;
    };

export type Navigate = (action: NavigationAction) => void;

export function useNavigation() {
  const { environmentId } = useEnvironment();
  const { repositories } = useRepositoryCatalog();
  const store = useStoredStore(
    `rebase:projects:v1:${environmentId}`,
    decodeProjects,
  );
  const [state, navigate] = useReducer(
    reduceNavigation,
    store.getSnapshot(),
    initialNavigation,
  );
  const { projects, ...view } = state;
  useEffect(() => {
    if (environmentId !== undefined) store.set(projects);
  }, [store, environmentId, projects]);
  const { openRepositoryIds, selectedRepositoryId, worktreePaths } = projects;
  const catalog = new Map(
    repositories.map((repository) => [repository.id, repository]),
  );
  const openRepositories = openRepositoryIds.flatMap(
    (id) => catalog.get(id) ?? [],
  );
  const navigation: Navigation = {
    ...view,
    openRepositories,
    selectedRepositoryId,
    worktreePaths,
    workspaceView:
      selectedRepositoryId !== undefined && catalog.has(selectedRepositoryId)
        ? view.workspaceView
        : "open-project",
  };
  return { navigation, navigate };
}

export function worktreePathFor(
  worktreePaths: Navigation["worktreePaths"],
  repository: { readonly id: string; readonly path: string },
) {
  return worktreePaths[repository.id] ?? repository.path;
}

export function reduceNavigation(
  navigation: NavigationState,
  action: NavigationAction,
): NavigationState {
  switch (action.type) {
    case "show-open-project":
      return {
        ...navigation,
        workspaceView: "open-project",
        repositorySettingsId: undefined,
        openProjectRequest: navigation.openProjectRequest + 1,
      };
    case "open-repository":
      return openRepository(navigation, action.repository);
    case "add-repository":
      return {
        ...navigation,
        projects: addRepository(navigation.projects, action.repository),
      };
    case "close-repository":
      return closeRepository(navigation, action.repositoryId);
    case "switch-worktree":
      return {
        ...navigation,
        projects: {
          ...navigation.projects,
          worktreePaths: {
            ...navigation.projects.worktreePaths,
            [action.repositoryId]: action.worktreePath,
          },
        },
      };
    case "collapse-sidebar":
      return navigation.sidebarCollapsed === action.collapsed
        ? navigation
        : { ...navigation, sidebarCollapsed: action.collapsed };
    case "show-settings":
      return { ...navigation, settingsSection: action.section };
    case "show-repository-settings":
      return { ...navigation, repositorySettingsId: action.repositoryId };
  }
}

function openRepository(
  navigation: NavigationState,
  repository: OpenRepository,
): NavigationState {
  return {
    ...navigation,
    projects: {
      ...addRepository(navigation.projects, repository),
      selectedRepositoryId: repository.id,
    },
    workspaceView: "repository",
    repositorySettingsId: undefined,
  };
}

function addRepository(
  projects: OpenProjects,
  repository: OpenRepository,
): OpenProjects {
  return projects.openRepositoryIds.includes(repository.id)
    ? projects
    : {
        ...projects,
        openRepositoryIds: [...projects.openRepositoryIds, repository.id],
      };
}

function closeRepository(
  navigation: NavigationState,
  repositoryId: string,
): NavigationState {
  const { projects } = navigation;
  const selectedRepositoryClosed =
    projects.selectedRepositoryId === repositoryId;
  return {
    ...navigation,
    projects: {
      ...projects,
      openRepositoryIds: projects.openRepositoryIds.filter(
        (id) => id !== repositoryId,
      ),
      selectedRepositoryId: selectedRepositoryClosed
        ? undefined
        : projects.selectedRepositoryId,
    },
    workspaceView: selectedRepositoryClosed
      ? "open-project"
      : navigation.workspaceView,
    repositorySettingsId:
      navigation.repositorySettingsId === repositoryId
        ? undefined
        : navigation.repositorySettingsId,
  };
}

export function initialNavigation(
  projects = decodeProjects(null),
): NavigationState {
  return {
    projects,
    sidebarCollapsed: false,
    workspaceView:
      projects.selectedRepositoryId === undefined
        ? "open-project"
        : "repository",
    settingsSection: undefined,
    repositorySettingsId: undefined,
    openProjectRequest: 0,
  };
}
