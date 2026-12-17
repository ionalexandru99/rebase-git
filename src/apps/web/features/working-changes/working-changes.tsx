import { IconAlertTriangle, IconCopy, IconX } from "@tabler/icons-react";
import { lazy, Suspense, useState } from "react";
import { Button, buttonVariants } from "#web/components/ui/button.tsx";
import { IconSwitch } from "#web/components/ui/icon-switch.tsx";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#web/components/ui/resizable.tsx";
import { CopyPill } from "#web/features/clipboard/copy-pill.tsx";
import { DiffWorkerPool } from "#web/features/file-diff/diff-worker-pool.tsx";
import {
  LargeFilesNotice,
  useLargeFiles,
} from "#web/features/large-files/large-files.tsx";
import { NoticeCard } from "#web/features/notifications/notice-card.tsx";
import { PersistentNotification } from "#web/features/notifications/persistent-notification.tsx";
import { OperationHeader } from "#web/features/operation-recovery/operation-controls.tsx";
import { ChangeFileTree } from "#web/features/working-changes/components/change-file-tree.tsx";
import { CommitEditor } from "#web/features/working-changes/components/commit-editor.tsx";
import { ConflictViewer } from "#web/features/working-changes/conflicts/conflict-viewer.tsx";
import { viewedChange } from "#web/features/working-changes/hooks/use-change-selection.ts";
import {
  useWorkingChangesView,
  type WorkingChangesTarget,
  type WorkingChangesView,
} from "#web/features/working-changes/hooks/use-working-changes-view.ts";
import { IgnoreConfirmation } from "#web/features/working-changes/ignore-paths.tsx";
import { isShowChangeInput } from "#web/features/working-changes/show-change.ts";
import { usePanelFeature } from "#web/features/workspace-panel/api.ts";
import { cn } from "#web/lib/utils.ts";

const ChangeDiffViewer = lazy(
  () =>
    import("#web/features/working-changes/components/change-diff-viewer.tsx"),
);
const FolderDiff = lazy(
  () => import("#web/features/working-changes/components/folder-diff.tsx"),
);

export function WorkingChanges({
  target,
  writable,
}: {
  readonly target: WorkingChangesTarget;
  readonly writable: boolean;
}) {
  const view = useWorkingChangesView(target);
  const [area, setArea] = useState<"diff" | "files">("diff");
  const largeFiles = useLargeFiles([
    ...(view.changes?.unstaged ?? []),
    ...(view.changes?.staged ?? []),
  ]);
  const [hunk, setHunk] = useState<{
    readonly file: string;
    readonly index: number;
  } | null>(null);
  const { selection } = view;
  const viewed = viewedChange(selection);
  const file = `${viewed?.section}:${viewed?.path}`;
  return (
    <section
      className="@container/changes flex h-full min-h-0 flex-col"
      aria-label="Working changes"
      aria-busy={view.busy}
    >
      <OperationHeader scope={target} />
      {view.active && view.amendNotice && (
        <AmendNotice key={view.amendNotice.head} {...view.amendNotice} />
      )}
      {largeFiles.missing ? <LargeFilesNotice /> : null}
      {view.error ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-destructive/30 border-b bg-destructive/10 px-3 py-2 text-meta"
        >
          <span className="flex-1">{view.error}</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={view.refresh}
            disabled={view.busy}
          >
            Refresh
          </Button>
        </div>
      ) : null}
      <IgnoreConfirmation ignore={view.ignore} busy={view.busy} />
      <div className="flex shrink-0 border-border border-b px-2 py-1 @min-[35rem]/changes:hidden">
        <IconSwitch
          label="Working changes view"
          options={[
            { value: "diff", label: "Diff" },
            { value: "files", label: "Files" },
          ]}
          value={area}
          onChange={setArea}
        />
      </div>
      <ResizablePanelGroup
        orientation="horizontal"
        className={cn(
          "min-h-0 flex-1",
          area === "diff"
            ? "@max-[35rem]/changes:grid! @max-[35rem]/changes:grid-rows-[minmax(0,1fr)_12.25rem]"
            : "@max-[35rem]/changes:[&>#change-diff]:hidden!",
        )}
      >
        <ResizablePanel id="change-diff" minSize="16rem">
          {selection?.section === "conflicts" ? (
            <ConflictViewer
              view={view}
              scope={{
                repositoryId: target.repositoryId,
                worktreePath: target.worktreePath,
              }}
              writable={writable}
            />
          ) : (
            <Suspense
              fallback={
                <p className="p-4 text-meta text-muted-foreground">
                  Loading diff viewer…
                </p>
              }
            >
              {selection !== null && "folder" in selection ? (
                <FolderDiff
                  key={`${selection.section}:${selection.folder}`}
                  view={view}
                  folder={selection}
                />
              ) : (
                <ChangeDiffViewer
                  key={`${file}:${view.diff.value?.revision}`}
                  view={view}
                  writable={writable}
                  act={view.act}
                  hunk={hunk?.file === file ? hunk.index : null}
                  onHunk={(index) =>
                    setHunk(index === null ? null : { file, index })
                  }
                />
              )}
            </Suspense>
          )}
        </ResizablePanel>
        <ResizableHandle
          aria-label="Resize changed-file tree"
          className="@max-[35rem]/changes:hidden"
        />
        <ResizablePanel
          id="change-tree"
          defaultSize="18rem"
          groupResizeBehavior="preserve-pixel-size"
          minSize="18rem"
          maxSize="26rem"
        >
          <ResizablePanelGroup
            orientation="vertical"
            className={cn(
              "border-border @min-[35rem]/changes:border-l",
              area === "diff" &&
                "@max-[35rem]/changes:[&>#change-files]:hidden!",
            )}
          >
            <ResizablePanel id="change-files" minSize="10rem">
              <ChangeFileTree view={view} writable={writable} act={view.act} />
            </ResizablePanel>
            <ResizableHandle
              aria-label="Resize commit editor"
              className={
                area === "diff" ? "@max-[35rem]/changes:hidden" : undefined
              }
            />
            <ResizablePanel
              id="change-composer"
              defaultSize="12.25rem"
              groupResizeBehavior="preserve-pixel-size"
              minSize="12.25rem"
              maxSize="60%"
            >
              <CommitEditor view={view} writable={writable} />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
    </section>
  );
}

function AmendNotice({
  title,
  head,
  unsaved,
  message,
  dismiss,
}: NonNullable<WorkingChangesView["amendNotice"]>) {
  return (
    <PersistentNotification>
      <div className="px-3 py-2.5" role="alert">
        <NoticeCard
          icon={
            <IconAlertTriangle
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-warning"
            />
          }
          heading={<h2 className="text-control font-medium">{title}</h2>}
          body={
            <p className="mt-1 text-body text-muted-foreground">
              Your draft for <code>{head.slice(0, 8)}</code> is{" "}
              {unsaved ? "not saved." : "saved."}
            </p>
          }
          dismiss={
            <Button
              aria-label="Dismiss notification"
              size="icon-xs"
              variant="ghost"
              onClick={dismiss}
            >
              <IconX />
            </Button>
          }
          actions={
            <CopyPill
              value={message}
              label="draft"
              className={buttonVariants({ variant: "outline", size: "xs" })}
            >
              <IconCopy /> Copy draft
            </CopyPill>
          }
        />
      </div>
    </PersistentNotification>
  );
}

export function WorkingChangesPanel() {
  const feature = usePanelFeature();
  if (feature?.scope === undefined || feature.environment === undefined)
    return <Disconnected />;
  const { active, environment, scope } = feature;
  const { connected, writable } = environment;
  const { environmentId, repositoryId, worktreePath } = scope;
  return (
    <DiffWorkerPool>
      {connected ? null : <Disconnected />}
      <div className="h-full min-h-0" hidden={!connected}>
        <WorkingChanges
          target={{
            repositoryId,
            worktreePath,
            draftKey: JSON.stringify([
              environmentId,
              repositoryId,
              worktreePath,
            ]),
            active: connected && active,
            requested: isShowChangeInput(feature.input)
              ? feature.input
              : undefined,
          }}
          writable={connected && writable}
        />
      </div>
    </DiffWorkerPool>
  );
}

function Disconnected() {
  return (
    <div className="flex h-full items-center justify-center p-6 text-body text-muted-foreground">
      Connect to the repository to review changes.
    </div>
  );
}
