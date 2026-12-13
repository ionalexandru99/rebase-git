import { IconArrowUp } from "@tabler/icons-react";
import { useRef, useState } from "react";
import { RepositoryPushApi } from "#contracts/repository-push/repository-push.contract.ts";
import { ToolbarButton } from "#web/components/ui/toolbar-button.tsx";
import {
  useErrorToast,
  useStatusToast,
} from "#web/features/notifications/notifications.tsx";
import { ConfirmNotice } from "#web/features/notifications/persistent-notification.tsx";
import { useScopedRepositoryRefs } from "#web/features/refs/repository-refs.ts";
import {
  describeProgress,
  describePushed,
  destinationName,
  type ForcePushReview,
  fastForwardRequest,
  forcePushRequest,
  forcePushReview,
  type PushRequest,
  type PushTarget,
  pushFailureMessages,
  remoteMoved,
} from "#web/features/remote-sync/push-target.ts";
import { useRepositoryScope } from "#web/platform/query/repository-scope.tsx";
import {
  describeFailure,
  rejection,
} from "#web/platform/query/request-failure.ts";
import { useCommand } from "#web/platform/query/use-command.ts";

export type Push = ReturnType<typeof usePush>;

export function usePush(pull: (branch: string) => void) {
  const errorToast = useErrorToast();
  const statusToast = useStatusToast();
  const { refs } = useScopedRepositoryRefs();
  const verification = useCommand(RepositoryPushApi.verify);
  const title = useRef<string | null>(null);
  const largeFiles = useRef(false);
  const command = useCommand(RepositoryPushApi.push, {
    progress: (update) => {
      if (title.current === null) return;
      if (!update.largeFiles && !largeFiles.current) return;
      largeFiles.current = update.largeFiles;
      statusToast.progress(
        "push",
        update.largeFiles ? "Pushing large files" : title.current,
        {
          cancel: () => command.cancel(),
          ...(update.largeFiles ? { percent: update.percent } : {}),
        },
      );
    },
  });
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<ForcePushReview | null>(null);
  const [pushing, setPushing] = useState(false);
  const running = command.running || verification.running || pushing;
  const worktreePath = useRepositoryScope()?.worktreePath;
  const [reviewedIn, setReviewedIn] = useState(worktreePath);
  if (reviewedIn !== worktreePath) {
    setReviewedIn(worktreePath);
    if (!pushing) setReview(null);
  }

  const verify = async (request: PushRequest) => {
    const { branch, destination, setUpstream } = request;
    const name = destinationName(destination);
    const target = refs?.branches.find(
      (local) => local.name === branch,
    )?.target;
    const previous =
      refs?.remoteBranches.find(
        (remote) =>
          remote.remote === destination.remote &&
          remote.name === destination.branch,
      )?.target ?? null;
    statusToast.progress("push", `Checking ${name}`);
    const result = await verification.run({
      destination,
      ...(setUpstream && target ? { publish: { branch, target } } : {}),
    });
    if (result._tag !== "Ok")
      statusToast.warning(
        "push",
        `Couldn't verify ${name}`,
        "Check the remote before pushing again.",
        {
          label: "Verify",
          run: () => void verify(request),
        },
      );
    else if (result.value === target)
      statusToast.success("push", `${name} updated`);
    else if (result.value === previous)
      statusToast.success("push", `${name} unchanged`);
    else
      statusToast.warning(
        "push",
        `${name} changed`,
        "Review the branch before pushing again.",
      );
  };

  const pushBranch = (request: PushRequest, reviewed: boolean) => {
    if (!command.canRun || running) return;
    largeFiles.current = false;
    title.current = null;
    if (reviewed) setPushing(true);
    else {
      title.current = describeProgress(request);
      statusToast.progress("push", title.current, {
        cancel: command.cancel,
      });
    }
    void command.run(request).then((result) => {
      if (result._tag === "Ok")
        statusToast.success("push", describePushed(request));
      else if (result._tag === "Cancelled") void verify(request);
      else if (!request.setUpstream && remoteMoved(rejection(result)))
        errorToast.show("push", describeFailure(result, pushFailureMessages), {
          label: "Pull",
          run: () => pull(request.branch),
        });
      else errorToast.failure("push", result, pushFailureMessages);
      if (!reviewed) return;
      setPushing(false);
      setReview(null);
    });
  };

  const requestForcePush = (target: PushTarget) => {
    const review = forcePushReview(target);
    if (review === undefined || running) return;
    setReview(review);
  };

  return {
    canRun: command.canRun,
    running,
    review,
    reviewTrigger,
    requestForcePush,
    push: (target: PushTarget) => {
      const request = fastForwardRequest(target);
      if (request !== undefined) pushBranch(request, false);
    },
    confirm: () => {
      if (review !== null) pushBranch(forcePushRequest(review), true);
    },
    cancel: () => {
      setReview(null);
      reviewTrigger.current?.focus();
    },
    stop: command.cancel,
  };
}

function canPush(push: Push, target: PushTarget, operationBusy: boolean) {
  const upstream = target.upstream;
  const tracked = upstream !== undefined && !upstream.gone;
  const busy = !push.canRun || operationBusy || push.running;
  return !busy && (!tracked || upstream.ahead > 0);
}

export function PushButton({
  push,
  target,
  operationBusy,
  className,
}: {
  readonly push: Push;
  readonly target: PushTarget;
  readonly operationBusy: boolean;
  readonly className?: string;
}) {
  const upstream = target.upstream;
  const outgoing = upstream === undefined || upstream.gone ? 0 : upstream.ahead;
  return (
    <ToolbarButton
      aria-label={push.running ? "Pushing" : pushLabel(target)}
      className={className}
      disabled={!canPush(push, target, operationBusy)}
      onClick={() => push.push(target)}
    >
      <IconArrowUp aria-hidden="true" className="size-3.5" />
      {push.running || outgoing === 0 ? null : (
        <span className="text-success tabular-nums">{outgoing}</span>
      )}
    </ToolbarButton>
  );
}

function pushLabel({ branch, upstream }: PushTarget) {
  if (upstream === undefined || upstream.gone) return `Push ${branch}`;
  const name = destinationName(upstream.destination);
  if (upstream.ahead === 0) return `Push ${branch} to ${name}`;
  return `Push ${upstream.ahead} commits to ${name}`;
}

export function PushNotice({ push }: { readonly push: Push }) {
  if (push.review === null) return null;
  return <ForcePushConfirmation push={push} review={push.review} />;
}

function ForcePushConfirmation({
  push,
  review,
}: {
  readonly push: Push;
  readonly review: ForcePushReview;
}) {
  return (
    <ConfirmNotice
      notice="push"
      action="Force push"
      busy={push.running ? "Force pushing" : undefined}
      disabled={!push.canRun}
      onCancel={push.cancel}
      onConfirm={push.confirm}
      onStop={push.stop}
      title={`Force push to ${destinationName(review.destination)}?`}
    >
      <p className="wrap-anywhere">
        Pushing <strong className="text-foreground">{review.branch}</strong>{" "}
        will remove{" "}
        <strong className="text-foreground">
          {review.removed} remote-only{" "}
          {review.removed === 1 ? "commit" : "commits"}
        </strong>{" "}
        from the remote branch.
      </p>
    </ConfirmNotice>
  );
}
