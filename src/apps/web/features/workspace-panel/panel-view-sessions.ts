import type { WorkspacePanelOpenAction } from "#web/features/workspace-panel/workspace-panel-definitions.ts";
import type {
  PanelViewState,
  WorkspacePanelScope,
} from "#web/features/workspace-panel/workspace-panel-session.ts";
import { createWorkspacePanelStore } from "#web/features/workspace-panel/workspace-panel-store.ts";
import { createStore } from "#web/platform/store/store.ts";

function createPanelSession(key: string, scope: WorkspacePanelScope) {
  const view = createStore<PanelViewState>({
    mounted: false,
    targets: {},
    contents: {},
  });
  return {
    key,
    scope,
    store: createWorkspacePanelStore(key),
    getSnapshot: view.getSnapshot,
    subscribe: view.subscribe,
    update: (next: Partial<PanelViewState>) =>
      view.set({ ...view.getSnapshot(), ...next }),
  };
}

export type PanelSession = ReturnType<typeof createPanelSession>;

export function createSessionCollection() {
  const sessions = new Map<string, PanelSession>();
  const snapshot = createStore<readonly PanelSession[]>([]);
  const publish = () => snapshot.set([...sessions.values()]);
  const acquire = (scope: WorkspacePanelScope) => {
    const key = JSON.stringify([
      scope.environmentId,
      scope.repositoryId,
      scope.logicalRepositoryId,
      scope.worktreePath,
    ]);
    return sessions.get(key) ?? createPanelSession(key, scope);
  };
  return {
    getSnapshot: snapshot.getSnapshot,
    subscribe: snapshot.subscribe,
    acquire,
    open: (scope: WorkspacePanelScope, action: WorkspacePanelOpenAction) => {
      const session = acquire(scope);
      sessions.set(session.key, session);
      session.store.dispatch(action);
    },
    attach: (session: PanelSession) => {
      sessions.set(session.key, session);
      session.update({ mounted: true });
      if (!snapshot.getSnapshot().includes(session)) {
        publish();
      }
      return () => session.update({ mounted: false, targets: {} });
    },
    retain: (repositoryIds: readonly string[]) => {
      let changed = false;
      for (const [key, session] of sessions) {
        if (!repositoryIds.includes(session.scope.repositoryId)) {
          sessions.delete(key);
          changed = true;
        }
      }
      if (changed) {
        publish();
      }
    },
  };
}
