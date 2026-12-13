import {
  IconArrowBarToDown,
  IconArrowUp,
  IconChevronDown,
  IconGitFork,
} from "@tabler/icons-react";
import { type ReactNode, type Ref, useEffect, useEffectEvent } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { ToolbarButton } from "#web/components/ui/toolbar-button.tsx";
import { useStatusToast } from "#web/features/notifications/notifications.tsx";
import { useWorktreeOperation } from "#web/features/operation-recovery/use-operation.ts";
import {
  useActiveHead,
  useScopedRepositoryRefs,
} from "#web/features/refs/repository-refs.ts";
import {
  type Push,
  PushButton,
  PushNotice,
  usePush,
} from "#web/features/remote-sync/push.tsx";
import {
  destinationName,
  type PushUpstream,
  resolvePushTarget,
} from "#web/features/remote-sync/push-target.ts";
import { type Pull, usePull } from "#web/features/remote-sync/use-pull.ts";
import { useRepositoryScope } from "#web/platform/query/repository-scope.tsx";

export function RemoteSync({
  children,
}: {
  readonly children: (actions: ReactNode) => ReactNode;
}) {
  const pull = usePull();
  const push = usePush((branch) => void pull.pull(branch));
  const toast = useStatusToast();
  const skipped = pull.skippedWorktrees?.join("\n");
  const reportSkipped = useEffectEvent((paths: string) =>
    toast.warning(
      "settleBranches",
      "Skipped automatic worktree cleanup",
      paths,
    ),
  );
  useEffect(() => {
    if (skipped) reportSkipped(skipped);
  }, [skipped]);
  return (
    <>
      <PushNotice push={push} />
      {children(<SyncActions pull={pull} push={push} />)}
    </>
  );
}

const segment =
  "h-full rounded-none border-0 border-border border-l px-1.5 first:border-l-0";

function SyncActions({
  pull,
  push,
}: {
  readonly pull: Pull;
  readonly push: Push;
}) {
  const scope = useRepositoryScope();
  const { refs } = useScopedRepositoryRefs();
  const recovery = useWorktreeOperation(scope);
  const recoveryBusy =
    recovery !== null &&
    (recovery.busy ||
      recovery.checking ||
      (recovery.operation !== null && recovery.operation.kind !== "idle"));
  const activeBranch = useActiveHead()?.branch;
  const incoming =
    refs?.branches.find(({ name }) => name === activeBranch)?.upstream
      ?.behind ?? 0;
  const pushTarget = resolvePushTarget(refs, activeBranch);
  const upstream = pushTarget?.upstream;
  const diverged =
    upstream && !upstream.gone && upstream.ahead > 0 && upstream.behind > 0;
  const ready = pull.canRun && pull.ready && !recoveryBusy && !pull.pulling;
  const pullBranch = () => {
    if (push.review !== null && !push.running) push.cancel();
    if (activeBranch !== undefined) void pull.pull(activeBranch);
  };
  return (
    <>
      {pushTarget && diverged ? (
        <DivergedMenu
          ref={push.reviewTrigger}
          upstream={upstream}
          disabled={recoveryBusy || pull.pulling || push.running}
          onPull={ready ? pullBranch : undefined}
          onForcePush={
            push.canRun && upstream.remoteOid !== undefined
              ? () => push.requestForcePush(pushTarget)
              : undefined
          }
        />
      ) : (
        <div className="flex h-7 shrink-0 items-center overflow-hidden rounded-control border border-border">
          {pull.available ? (
            <ToolbarButton
              aria-label={pullLabel(pull.pulling, incoming)}
              className={segment}
              disabled={!ready || activeBranch === undefined}
              onClick={pullBranch}
            >
              <IconArrowBarToDown aria-hidden="true" className="size-3.5" />
              {pull.pulling || incoming === 0 ? null : (
                <span className="text-destructive tabular-nums">
                  {incoming}
                </span>
              )}
            </ToolbarButton>
          ) : null}
          {scope === undefined || pushTarget === undefined ? null : (
            <PushButton
              push={push}
              target={pushTarget}
              operationBusy={recoveryBusy}
              className={segment}
            />
          )}
        </div>
      )}
      <FetchStatus
        connected={scope?.connected !== false}
        failed={pull.fetchFailed}
        fetching={pull.fetching}
      />
    </>
  );
}

function DivergedMenu({
  ref,
  upstream,
  disabled,
  onPull,
  onForcePush,
}: {
  readonly ref: Ref<HTMLButtonElement>;
  readonly upstream: PushUpstream;
  readonly disabled: boolean;
  readonly onPull: (() => void) | undefined;
  readonly onForcePush: (() => void) | undefined;
}) {
  const { ahead, behind, destination } = upstream;
  const name = destinationName(destination);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={ref}
        render={
          <ToolbarButton className="border-border bg-warning-surface px-2 text-warning tabular-nums" />
        }
        aria-label={`Diverged from ${name}, ${ahead} ahead and ${behind} behind`}
        disabled={disabled || (!onPull && !onForcePush)}
      >
        <IconGitFork aria-hidden="true" className="size-3.5" />
        Diverged
        <IconArrowBarToDown aria-hidden="true" className="size-3.5" />
        {behind}
        <IconArrowUp aria-hidden="true" className="size-3.5" />
        {ahead}
        <IconChevronDown aria-hidden="true" className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-fit min-w-52 max-w-[min(22rem,90vw)]">
        <DropdownMenuItem
          className="h-auto min-h-8 py-1 wrap-anywhere"
          disabled={!onPull}
          onClick={onPull}
        >
          <IconArrowBarToDown aria-hidden="true" />
          Pull from {name}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive data-highlighted:text-destructive"
          disabled={!onForcePush}
          onClick={onForcePush}
        >
          <IconArrowUp aria-hidden="true" />
          Force push…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FetchStatus({
  connected,
  fetching,
  failed,
}: {
  readonly connected: boolean;
  readonly fetching: boolean;
  readonly failed: boolean;
}) {
  if (fetching || (connected && !failed)) return null;
  return (
    <span className="text-meta text-destructive" role="status">
      {connected ? "Fetch failed" : "You're offline"}
    </span>
  );
}

function pullLabel(pulling: boolean, incoming: number) {
  if (pulling) return "Pulling";
  if (incoming === 0) return "Pull";
  return `Pull ${incoming} incoming ${incoming === 1 ? "commit" : "commits"}`;
}
