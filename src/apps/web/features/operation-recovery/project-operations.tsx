import { IconChevronRight, IconFolder } from "@tabler/icons-react";
import { useState } from "react";
import { RepositoryOperationsApi } from "#contracts/repository-operations/repository-operations.contract.ts";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#web/components/ui/popover.tsx";
import { operationKindLabel } from "#web/features/operation-recovery/operation-messages.ts";
import type { OpenRepository } from "#web/features/project-navigation/projects-sidebar.tsx";
import { useOpenWorktreePanel } from "#web/features/workspace-panel/workspace-panel-sessions.tsx";
import { worktreeName } from "#web/features/worktrees/worktree-draft.ts";
import { useEnvironment } from "#web/platform/query/environment-context.tsx";
import { useEnvironmentQuery } from "#web/platform/query/environment-query.ts";

export function ProjectOperations({
  repository,
  onOpen,
  collapsed = false,
}: {
  readonly repository: OpenRepository;
  readonly onOpen: (worktreePath?: string) => void;
  readonly collapsed?: boolean;
}) {
  const { connected } = useEnvironment();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const openPanel = useOpenWorktreePanel(repository);
  const { id, name } = repository;
  const paused = useEnvironmentQuery(
    RepositoryOperationsApi.paused,
    { repositoryId: id },
    {
      changes: "index",
      staleTime: 0,
      refetchOnWindowFocus: "always",
    },
  );
  const operations = paused.data;
  if (!connected || paused.isError || !operations?.length) {
    if (open) setOpen(false);
    return null;
  }
  const label = `Paused Git operations in ${name}`;
  function select(worktreePath?: string) {
    if (worktreePath)
      openPanel(worktreePath, { type: "open", kind: "changes" });
    setOpen(false);
    onOpen(worktreePath);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setChecking(true);
          void paused
            .refetch({ cancelRefetch: false })
            .finally(() => setChecking(false));
        }
      }}
    >
      <PopoverTrigger
        aria-label={label}
        className={`absolute rounded-control outline-2 outline-yellow-500 dark:outline-yellow-300 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${collapsed ? "inset-0 -outline-offset-2" : "left-2.5 size-7.5 outline-offset-1"}`}
      />
      <PopoverContent
        align="start"
        aria-label={label}
        className="max-h-80 w-72 max-w-[90vw] overflow-y-auto p-1"
      >
        {collapsed ? (
          <button
            type="button"
            className="w-full rounded-control px-2 py-1.5 text-left text-body hover:bg-accent"
            onClick={() => select()}
          >
            Open {name}
          </button>
        ) : (
          <p className="truncate px-2 py-1.5 text-meta font-medium text-muted-foreground">
            {name}
          </p>
        )}
        {operations.map(({ worktreePath, kind, conflicts }) => {
          const folder = worktreeName(worktreePath);
          const duplicate = operations.some(
            (other) =>
              other.worktreePath !== worktreePath &&
              worktreeName(other.worktreePath) === folder,
          );
          return (
            <button
              key={worktreePath}
              type="button"
              disabled={checking}
              onClick={() => select(worktreePath)}
              className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-body hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
            >
              <IconFolder aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                {duplicate ? worktreePath : folder}
                <span className="flex items-center gap-1.5 text-meta text-warning">
                  <span className="size-1.5 rounded-full bg-current" />
                  {operationKindLabel(kind)}
                  {conflicts
                    ? ` · ${conflicts} ${conflicts === 1 ? "conflict" : "conflicts"}`
                    : " paused"}
                </span>
              </span>
              <IconChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
