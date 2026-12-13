import { useState } from "react";
import type { WorktreeScope } from "#contracts/git/git-values.contract.ts";
import type {
  OperationAction,
  OperationKind,
  RepositoryOperation,
  RepositoryOperationsApi,
} from "#contracts/repository-operations/repository-operations.contract.ts";
import { useErrorToast } from "#web/features/notifications/notifications.tsx";
import {
  useOperationAction,
  useWorktreeOperation,
} from "#web/features/operation-recovery/use-operation.ts";
import { useRepositoryScope } from "#web/platform/query/repository-scope.tsx";
import type {
  Command,
  CommandResult,
} from "#web/platform/query/use-command.ts";

export interface OperationRecoveryState {
  readonly operation: RepositoryOperation | null;
  readonly connected: boolean;
  readonly checking: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly completed: CompletedOperation | null;
}

interface CompletedOperation {
  readonly kind: OperationKind;
  readonly aborted: boolean;
}

type ExecuteRoute = typeof RepositoryOperationsApi.execute;

const headerPhases: ReadonlySet<RepositoryOperation["phase"]> = new Set([
  "conflicts",
  "ready",
  "empty",
  "edit",
]);

export function showsOperationHeader(state: OperationRecoveryState) {
  return (
    state.connected &&
    state.operation !== null &&
    headerPhases.has(state.operation.phase)
  );
}

export function useOperationRecovery(
  scope: WorktreeScope | undefined,
  options: { readonly polling?: boolean } = {},
) {
  const repository = useRepositoryScope();
  const status = useWorktreeOperation(
    scope,
    options.polling ? "poll" : "recovery",
  );
  const matched = status === null ? undefined : scope;
  const action = useOperationAction(matched);
  const errorToast = useErrorToast();
  const finished = lastExecution(action, matched);
  const [retrying, setRetrying] = useState(false);
  const [observedKind, setObservedKind] = useState<OperationKind | null>(null);
  const [forgotten, setForgotten] = useState(0);
  const operation = status?.revalidating ? null : (status?.operation ?? null);
  if (operation !== null && operation.kind !== "idle") {
    if (operation.kind !== observedKind) setObservedKind(operation.kind);
    if (finished !== null && finished.submittedAt > forgotten)
      setForgotten(finished.submittedAt);
  }
  const connected = status !== null && (repository?.connected ?? false);
  const busy = (status?.busy ?? false) || retrying;

  const execute = (choice: OperationAction, revision: string) => {
    if (
      matched === undefined ||
      status === null ||
      busy ||
      status.checking ||
      !connected ||
      operation === null ||
      !allows(operation, choice)
    )
      return;
    const continueFresh = async () => {
      setRetrying(true);
      const fresh = await status.read();
      if (stillReady(fresh, operation.kind))
        errorToast.failure(
          choice,
          await action.run({ action: choice, revision: fresh.revision }),
        );
      setRetrying(false);
    };
    void action.run({ action: choice, revision }).then((result) => {
      if (choice === "continue" && staleRejection(result)) void continueFresh();
      else errorToast.failure(choice, result);
    });
  };

  const state: OperationRecoveryState = {
    operation,
    connected,
    checking: status?.checking ?? true,
    busy,
    error: status?.error ?? null,
    completed:
      operation?.kind === "idle" &&
      observedKind !== null &&
      finished !== null &&
      finished.submittedAt > forgotten
        ? { kind: observedKind, aborted: finished.aborted }
        : null,
  };
  return {
    state,
    writable: action.canRun,
    execute,
    refresh: () => status?.refresh(),
    dismiss: () => {
      if (finished !== null) setForgotten(finished.submittedAt);
    },
  };
}

function lastExecution(
  action: Command<ExecuteRoute>,
  scope: WorktreeScope | undefined,
) {
  const last = action.lastOk;
  return scope !== undefined && last?.value.kind === "idle"
    ? { submittedAt: last.submittedAt, aborted: last.input.action === "abort" }
    : null;
}

function staleRejection(result: CommandResult<ExecuteRoute>) {
  return result._tag === "Rejected" && result.failure.reason === "Stale";
}

function stillReady(
  operation: RepositoryOperation | null,
  kind: OperationKind,
): operation is RepositoryOperation {
  return (
    operation !== null &&
    operation.kind === kind &&
    operation.phase === "ready" &&
    operation.unresolvedPaths.length === 0
  );
}

function allows(operation: RepositoryOperation, action: OperationAction) {
  return operation.actions.some(
    (candidate) => candidate.action === action && candidate.enabled,
  );
}
