import { IconGitBranch } from "@tabler/icons-react";
import {
  type OperationStarted,
  type PlanStep,
  RepositoryOperationsApi,
  type StartOperation,
} from "#contracts/repository-operations/repository-operations.contract.ts";
import type {
  ErrorAction,
  StatusToast,
} from "#web/features/notifications/notifications.tsx";
import { useCommand } from "#web/platform/query/use-command.ts";

type Operation = StartOperation["operation"];

function rewrite(plan: readonly PlanStep[]) {
  const changes = plan.filter((step) => step.action !== "pick");
  const first = changes[0];
  if (first && changes.every((step) => step.action === "drop")) {
    const target =
      changes.length === 1
        ? first.commit.slice(0, 8)
        : `${changes.length} commits`;
    return {
      verb: "Dropping",
      target,
      completed: (branch: string) => `Dropped ${target} from ${branch}`,
    };
  }
  const base = plan[0];
  if (
    base &&
    first &&
    changes.every(
      (step, index) => step.action === "squash" && step === plan[index + 1],
    )
  ) {
    const target = base.commit.slice(0, 8);
    return {
      verb: "Squashing into",
      target,
      completed: (branch: string) =>
        `Squashed commits into ${target} on ${branch}`,
    };
  }
  return {
    verb: "Rewriting",
    target:
      plan.length === 1
        ? `commit ${base?.commit.slice(0, 8)}`
        : `${plan.length} commits`,
    completed: (branch: string) => `Rewrote history on ${branch}`,
  };
}

function describe(operation: Operation): {
  action: ErrorAction;
  verb: string;
  target: string;
  completed?: (branch: string) => string;
} {
  switch (operation._tag) {
    case "Merge":
      return {
        action: "merge",
        verb: operation.mode === "squash" ? "Squashing" : "Merging",
        target: operation.source.ref ?? operation.source.commit.slice(0, 8),
      };
    case "Rebase":
      if (operation.plan && operation.onto.ref === null)
        return { action: "rebase", ...rewrite(operation.plan) };
      return {
        action: "rebase",
        verb: "Rebasing onto",
        target: operation.onto.ref ?? operation.onto.commit.slice(0, 8),
      };
    case "CherryPick":
    case "Revert": {
      const first = operation.commits[0]?.slice(0, 8);
      const count = operation.commits.length;
      const target =
        count === 1 && first
          ? first
          : `${count} commits starting with ${first}`;
      return operation._tag === "CherryPick"
        ? { action: "cherryPick", verb: "Cherry-picking", target }
        : { action: "revert", verb: "Reverting", target };
    }
  }
}

export function OperationBadge() {
  const { latest } = useCommand(RepositoryOperationsApi.start);
  if (!latest?.pending || !latest.input) return null;
  const { verb, target } = describe(latest.input.operation);
  const label = `${verb} ${target}…`;
  return (
    <output
      aria-label={label}
      className="flex min-w-0 max-w-full items-center gap-1 rounded-control border border-warning/25 bg-warning-surface px-1.5 py-0.5 text-meta font-medium text-warning"
    >
      <IconGitBranch aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="line-clamp-2 wrap-anywhere">{label}</span>
    </output>
  );
}

export function reportCompletion(
  toast: StatusToast,
  operation: Operation,
  branch: string,
  { outcome, stashKept }: OperationStarted,
) {
  if (outcome === "Stopped" || stashKept) return;
  const { action, target, completed } = describe(operation);
  if (completed)
    return toast.success(
      action,
      outcome === "UpToDate" ? `No changes to ${branch}` : completed(branch),
    );
  switch (outcome) {
    case "UpToDate":
      return toast.success(
        action,
        `${branch} is already up to date with ${target}`,
      );
    case "FastForwarded":
      return toast.success(action, `Fast-forwarded ${branch} to ${target}`);
    case "Staged":
      return toast.success(
        action,
        action === "revert"
          ? `Staged revert of ${target} on ${branch}`
          : `Staged changes from ${target} on ${branch}`,
      );
    case "Rebased":
      return toast.success(action, `Rebased ${branch} onto ${target}`);
    case "Committed":
      if (action === "cherryPick")
        return toast.success(action, `Cherry-picked ${target} onto ${branch}`);
      if (action === "revert")
        return toast.success(action, `Reverted ${target} on ${branch}`);
      return toast.success(action, `Merged ${target} into ${branch}`);
  }
}
