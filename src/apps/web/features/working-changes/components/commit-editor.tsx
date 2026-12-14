import { IconCheck } from "@tabler/icons-react";
import { type KeyboardEvent, useId } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { useWorktreeOperation } from "#web/features/operation-recovery/use-operation.ts";
import type { WorkingChangesView } from "#web/features/working-changes/hooks/use-working-changes-view.ts";
import { usePanelFeature } from "#web/features/workspace-panel/api.ts";

const subjectSoftLimit = 50;
const subjectHardLimit = 72;

type CommitEditorView = Pick<
  WorkingChangesView,
  | "changes"
  | "draft"
  | "draftUnsaved"
  | "editDraft"
  | "amend"
  | "toggleAmend"
  | "busy"
  | "loading"
  | "commit"
  | "conflicts"
>;

export function CommitEditor({
  view,
  writable,
}: {
  readonly view: CommitEditorView;
  readonly writable: boolean;
}) {
  const { draft, busy, loading, amend, changes } = view;
  const recovery = useWorktreeOperation(usePanelFeature()?.scope);
  const operation = recovery?.operation;
  const editStop = operation?.kind === "rebase" && operation.phase === "edit";
  const blocked =
    recovery !== null &&
    (recovery.checking ||
      recovery.busy ||
      (operation?.kind !== "idle" && !editStop));
  const disabled = !writable || busy || loading;
  const staged = changes?.staged.length ?? 0;
  const all = staged === 0;
  const count = all
    ? view.conflicts.rows.length > 0
      ? 0
      : (changes?.unstaged.length ?? 0)
    : staged;
  const canCommit =
    !disabled &&
    !blocked &&
    Boolean(draft.subject.trim()) &&
    (amend || count > 0);
  const subjectLength = draft.subject.length;
  const showSubjectCount = subjectLength > subjectSoftLimit;
  const subjectCountId = useId();
  const onFieldKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.key !== "Enter" ||
      !(event.ctrlKey || event.metaKey)
    )
      return;
    event.preventDefault();
    if (canCommit) void view.commit();
  };
  return (
    <section
      className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto border-border border-t bg-background p-3"
      aria-label="Commit editor"
    >
      <div className="relative">
        <Input
          aria-label="Commit subject"
          aria-describedby={showSubjectCount ? subjectCountId : undefined}
          placeholder="Commit message"
          className={showSubjectCount ? "pr-13" : undefined}
          value={draft.subject}
          disabled={loading || busy}
          maxLength={2000}
          onKeyDown={onFieldKeyDown}
          onChange={(event) =>
            view.editDraft({ ...draft, subject: event.target.value })
          }
        />
        <span
          id={subjectCountId}
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {showSubjectCount
            ? `Subject length ${subjectLength} of ${subjectHardLimit} characters`
            : ""}
        </span>
        {showSubjectCount ? (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-meta tabular-nums ${
              subjectLength > subjectHardLimit
                ? "text-warning"
                : "text-muted-foreground"
            }`}
          >
            {subjectLength}/{subjectHardLimit}
          </span>
        ) : null}
      </div>
      <textarea
        aria-label="Commit description"
        placeholder="Description"
        className="min-h-12 w-full flex-1 resize-none rounded-control border border-input bg-field px-[calc(--spacing(3)-1px)] py-1.5 text-control text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
        value={draft.description}
        disabled={loading || busy}
        maxLength={28000}
        onKeyDown={onFieldKeyDown}
        onChange={(event) =>
          view.editDraft({ ...draft, description: event.target.value })
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-x-1">
        <label className="flex items-center gap-2 py-1 text-control text-muted-foreground has-disabled:opacity-50">
          <span className="relative grid size-4 shrink-0 place-items-center">
            <input
              type="checkbox"
              className="peer size-4 appearance-none rounded-control border border-input bg-field outline-none checked:border-primary checked:bg-primary focus-visible:ring-2 focus-visible:ring-ring/30"
              checked={amend}
              disabled={
                amend
                  ? !writable || busy
                  : disabled || changes?.head == null || blocked
              }
              onChange={(event) => view.toggleAmend(event.target.checked)}
            />
            <IconCheck
              aria-hidden="true"
              className="pointer-events-none absolute size-3 text-primary-foreground opacity-0 peer-checked:opacity-100"
              stroke={3}
            />
          </span>
          Amend last commit
        </label>
        <span aria-live="polite" className="text-meta text-warning">
          {view.draftUnsaved ? "Draft not saved" : ""}
        </span>
      </div>
      <Button
        className="w-full shrink-0 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        disabled={!canCommit}
        onClick={view.commit}
      >
        {busy
          ? "Working…"
          : amend
            ? "Amend commit"
            : `Commit ${all && count > 1 ? "all " : ""}${count} ${count === 1 ? "file" : "files"}`}
      </Button>
    </section>
  );
}
