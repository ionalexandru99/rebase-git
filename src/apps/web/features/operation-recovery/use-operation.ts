import { skipToken } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { WorktreeScope } from "#contracts/git/git-values.contract.ts";
import { RepositoryOperationsApi } from "#contracts/repository-operations/repository-operations.contract.ts";
import { useStatusToast } from "#web/features/notifications/notifications.tsx";
import { operationKindLabel } from "#web/features/operation-recovery/operation-messages.ts";
import { reportCompletion } from "#web/features/operation-recovery/operation-status.tsx";
import { useActiveHead } from "#web/features/refs/repository-refs.ts";
import { useEnvironment } from "#web/platform/query/environment-context.tsx";
import { useEnvironmentQuery } from "#web/platform/query/environment-query.ts";
import { useRepositoryScope } from "#web/platform/query/repository-scope.tsx";
import { describeFailure } from "#web/platform/query/request-failure.ts";
import {
  answer,
  type CommandInput,
  useCommand,
} from "#web/platform/query/use-command.ts";

const operationRefreshMilliseconds = 10_000;

type OperationRead = "observe" | "recovery" | "poll";

export function useOperation(
  scope: WorktreeScope | undefined,
  mode: OperationRead = "observe",
) {
  return useEnvironmentQuery(
    RepositoryOperationsApi.read,
    scope === undefined ? skipToken : operationScope(scope),
    {
      changes: "index",
      refetchOnWindowFocus: "always",
      ...(mode === "observe" ? {} : { staleTime: 0 }),
      ...(mode === "poll"
        ? { refetchInterval: operationRefreshMilliseconds }
        : {}),
    },
  );
}

export function useOperationAction(scope: WorktreeScope | undefined) {
  return useCommand(RepositoryOperationsApi.execute, {
    target: scope,
    answers: (operation, input) => [
      answer(RepositoryOperationsApi.read, operationScope(input), operation),
    ],
  });
}

export function useOperationStart(busy: string) {
  const head = useActiveHead();
  const toast = useStatusToast();
  const operation = useOperation(useRepositoryScope()).data;
  const command = useCommand(RepositoryOperationsApi.start, {
    answers: (value, input) => [
      answer(
        RepositoryOperationsApi.read,
        operationScope(input),
        value.operation,
      ),
    ],
  });
  return {
    head,
    run: async (input: CommandInput<typeof RepositoryOperationsApi.start>) => {
      const result = await command.run(input);
      if (result._tag === "Ok")
        reportCompletion(
          toast,
          input.operation,
          head?.branch ?? "HEAD",
          result.value,
        );
      return result;
    },
    canRun: command.canRun,
    running: command.running,
    pending: command.latest?.pending
      ? command.latest.input?.operation
      : undefined,
    blocked:
      operation !== undefined && operation.kind !== "idle"
        ? `${operationKindLabel(operation.kind)} in progress`
        : command.running
          ? busy
          : undefined,
  };
}

export function useWorktreeOperation(
  scope: WorktreeScope | undefined,
  mode: OperationRead = "observe",
) {
  const active = useRepositoryScope();
  const matches =
    active !== undefined &&
    scope !== undefined &&
    active.repositoryId === scope.repositoryId &&
    active.worktreePath === scope.worktreePath;
  const matched = matches ? scope : undefined;
  const query = useOperation(matched, mode);
  const disconnectedAt = useDisconnectedAt();
  const busy = useOperationAction(matched).running;
  if (!matches) return null;
  return {
    operation: query.data ?? null,
    revalidating: query.isFetching && !query.isFetchedAfterMount,
    checking:
      query.data === undefined ||
      query.isError ||
      query.dataUpdatedAt <= disconnectedAt,
    busy,
    error: query.isError ? describeFailure(query.error) : null,
    refresh: () => void query.refetch(),
    read: async () => (await query.refetch()).data ?? null,
  };
}

function useDisconnectedAt() {
  const { connected } = useEnvironment();
  const [disconnectedAt, setDisconnectedAt] = useState(0);
  useEffect(() => {
    if (!connected) setDisconnectedAt(Date.now());
  }, [connected]);
  return connected ? disconnectedAt : Number.POSITIVE_INFINITY;
}

function operationScope({
  repositoryId,
  worktreePath,
}: WorktreeScope): WorktreeScope {
  return { repositoryId, worktreePath };
}
