import { IconChevronRight } from "@tabler/icons-react";
import { skipToken } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { CommitInspectionApi } from "#contracts/commit-inspection/commit-inspection.contract.ts";
import { RepositoryChangesApi } from "#contracts/repository-changes/repository-changes.contract.ts";
import type { RepositoryCommit } from "#contracts/repository-history/repository-history.contract.ts";
import {
  type CherryPickResult,
  maximumCherryPickCommits,
} from "#contracts/repository-operations/repository-operations.contract.ts";
import type { Action } from "#web/components/ui/action-menu.tsx";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSubmenu,
  ContextMenuSubmenuTrigger,
} from "#web/components/ui/context-menu.tsx";
import { useErrorToast } from "#web/features/notifications/notifications.tsx";
import { useOperationStart } from "#web/features/operation-recovery/use-operation.ts";
import type { HistoryScopeQuery } from "#web/features/repository-history/history-view.ts";
import type { RepositoryHistory } from "#web/features/repository-history/repository-history.ts";
import { useWorkspacePanel } from "#web/features/workspace-panel/workspace-panel-provider.tsx";
import { useEnvironmentQuery } from "#web/platform/query/environment-query.ts";
import {
  type RepositoryScope,
  useRepositoryScope,
} from "#web/platform/query/repository-scope.tsx";

interface CherryPickPlan {
  readonly commits: readonly RepositoryCommit[];
  readonly merge: RepositoryCommit | undefined;
  readonly merges: number;
  readonly parents: readonly RepositoryCommit[];
}

type Run = (result: CherryPickResult, mainline: number | null) => void;

export type CherryPick = ReturnType<typeof useCherryPick>;

export function useCherryPick(
  history: Pick<RepositoryHistory, "ask"> | undefined,
) {
  const repository = useRepositoryScope();
  const start = useOperationStart("Cherry-picking…");
  const { head } = start;
  const panel = useWorkspacePanel();
  const errorToast = useErrorToast();
  const [plan, setPlan] = useState<CherryPickPlan>();
  const request = useRef(0);
  const changes = useEnvironmentQuery(
    RepositoryChangesApi.read,
    repository === undefined || plan === undefined
      ? skipToken
      : {
          repositoryId: repository.repositoryId,
          worktreePath: repository.worktreePath,
          amend: false,
        },
    { changes: "index" },
  );

  const open = (
    oids: readonly string[],
    scope: HistoryScopeQuery | undefined,
  ) => {
    const current = ++request.current;
    setPlan(undefined);
    if (
      history === undefined ||
      scope === undefined ||
      oids.length > maximumCherryPickCommits
    )
      return;
    void resolvePlan(history, scope, oids).then(
      (resolved) => {
        if (current === request.current) setPlan(resolved);
      },
      () => undefined,
    );
  };

  const run: Run = (result, mainline) => {
    if (plan === undefined || head === undefined) return;
    void start
      .run({
        expectedHead: head.commit,
        operation: {
          _tag: "CherryPick",
          commits: plan.commits.map(({ oid }) => oid),
          mainline,
          result,
        },
      })
      .then((outcome) => {
        if (outcome._tag === "Ok" && outcome.value.outcome === "Staged")
          panel.dispatch({ type: "open", kind: "changes" });
        errorToast.failure("cherryPick", outcome);
      });
  };

  const action = (count: number): Action | undefined => {
    if (head === undefined || repository === undefined) return undefined;
    if (count > maximumCherryPickCommits)
      return {
        id: "cherryPick",
        label: `Cherry-pick ${count} commits`,
        group: "operation",
        enabled: false,
        reason: `${maximumCherryPickCommits.toLocaleString("en-US")} commits at most`,
        run: () => undefined,
      };
    if (plan === undefined || plan.commits.length !== count) return undefined;
    const blocked = !repository.writable
      ? "Read only"
      : !start.canRun || !repository.connected
        ? "Offline"
        : (start.blocked ?? (plan.merges > 1 ? "Several merges" : undefined));
    return {
      id: "cherryPick",
      label: count === 1 ? "Cherry-pick" : `Cherry-pick ${count} commits`,
      group: "operation",
      enabled: blocked === undefined,
      ...(blocked === undefined ? {} : { reason: blocked }),
      run: () => undefined,
      submenu: {
        actions: [],
        lead: (
          <CherryPickItems
            plan={plan}
            repository={repository}
            staged={(changes.data?.staged.length ?? 0) > 0}
            run={run}
          />
        ),
      },
    };
  };
  return { open, action };
}

async function resolvePlan(
  history: Pick<RepositoryHistory, "ask">,
  scope: HistoryScopeQuery,
  oids: readonly string[],
): Promise<CherryPickPlan> {
  const [rows, found] = await Promise.all([
    history.ask({ _tag: "Locate", scope, oids }),
    history.ask({ _tag: "Commits", oids }),
  ]);
  const row = new Map(oids.map((oid, index) => [oid, rows[index]]));
  if (
    found.length !== oids.length ||
    found.some((commit) => row.get(commit.oid) === undefined)
  )
    throw new Error("A selected commit is not in the loaded history.");
  const commits = [...found].sort(
    (left, right) => (row.get(right.oid) ?? 0) - (row.get(left.oid) ?? 0),
  );
  const merges = commits.filter((commit) => commit.parents.length > 1);
  const merge = merges.length === 1 ? merges[0] : undefined;
  const parents =
    merge === undefined
      ? []
      : await history.ask({ _tag: "Commits", oids: merge.parents });
  return { commits, merge, merges: merges.length, parents };
}

function CherryPickItems({
  plan,
  repository,
  staged,
  run,
}: {
  readonly plan: CherryPickPlan;
  readonly repository: RepositoryScope;
  readonly staged: boolean;
  readonly run: Run;
}) {
  return (
    <>
      <ol
        aria-label="Cherry-pick order"
        className="max-h-64 overflow-y-auto px-1 pb-1"
      >
        {plan.commits.map((commit, index) => (
          <li
            key={commit.oid}
            className="flex h-6 min-w-0 items-center gap-2 px-1 text-meta"
          >
            <span className="w-4 shrink-0 text-right font-mono text-muted-foreground">
              {index + 1}
            </span>
            <span className="shrink-0 font-mono text-muted-foreground">
              {commit.oid.slice(0, 7)}
            </span>
            <span className="truncate">{commit.subject}</span>
          </li>
        ))}
      </ol>
      <ContextMenuSeparator />
      <ResultItem
        label="Commit"
        reason={undefined}
        plan={plan}
        repository={repository}
        run={(mainline) => run("commit", mainline)}
      />
      <ResultItem
        label="Stage without committing"
        reason={staged ? "Staged changes" : undefined}
        plan={plan}
        repository={repository}
        run={(mainline) => run("stage", mainline)}
      />
    </>
  );
}

function ResultItem({
  label,
  reason,
  plan,
  repository,
  run,
}: {
  readonly label: string;
  readonly reason: string | undefined;
  readonly plan: CherryPickPlan;
  readonly repository: RepositoryScope;
  readonly run: (mainline: number | null) => void;
}) {
  const { merge } = plan;
  if (merge === undefined || reason !== undefined)
    return (
      <ContextMenuItem
        disabled={reason !== undefined}
        onClick={() => run(null)}
      >
        <span className="flex-1">{label}</span>
        {reason === undefined ? null : (
          <span className="text-meta text-muted-foreground">{reason}</span>
        )}
      </ContextMenuItem>
    );
  return (
    <ContextMenuSubmenu>
      <ContextMenuSubmenuTrigger>
        <span className="flex-1">{label}</span>
        <IconChevronRight
          aria-hidden="true"
          className="size-3.5 text-muted-foreground"
        />
      </ContextMenuSubmenuTrigger>
      <ContextMenuContent submenu className="w-80">
        <p className="mb-1 truncate border-border border-b px-2 pt-1 pb-1.5 font-mono text-meta text-muted-foreground">
          Merge {merge.oid.slice(0, 7)} relative to
        </p>
        {merge.parents.map((parent, index) => (
          <ParentItem
            key={parent}
            merge={merge.oid}
            parent={parent}
            subject={plan.parents.find(({ oid }) => oid === parent)?.subject}
            reason={
              index > 0 && plan.commits.length > 1
                ? `Only the merge has parent ${index + 1}`
                : undefined
            }
            repository={repository}
            onClick={() => run(index + 1)}
          />
        ))}
      </ContextMenuContent>
    </ContextMenuSubmenu>
  );
}

function ParentItem({
  merge,
  parent,
  subject,
  reason,
  repository,
  onClick,
}: {
  readonly merge: string;
  readonly parent: string;
  readonly subject: string | undefined;
  readonly reason: string | undefined;
  readonly repository: RepositoryScope;
  readonly onClick: () => void;
}) {
  const inspection = useEnvironmentQuery(
    CommitInspectionApi.inspect,
    reason === undefined
      ? {
          repositoryId: repository.repositoryId,
          worktreePath: repository.worktreePath,
          oid: merge,
          parentOid: parent,
        }
      : skipToken,
    { changes: "none" },
  );
  const files = inspection.data?.files;
  return (
    <ContextMenuItem disabled={reason !== undefined} onClick={onClick}>
      <span className="shrink-0 font-mono text-meta text-muted-foreground">
        {parent.slice(0, 7)}
      </span>
      <span className="min-w-0 flex-1 truncate">{subject}</span>
      <span className="shrink-0 text-meta text-muted-foreground">
        {reason ??
          (files === undefined
            ? ""
            : files.length === 1
              ? files[0]?.path.split("/").at(-1)
              : `${files.length} files`)}
      </span>
    </ContextMenuItem>
  );
}
