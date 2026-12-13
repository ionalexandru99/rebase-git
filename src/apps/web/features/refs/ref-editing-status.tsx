import { ConfirmNotice } from "#web/features/notifications/persistent-notification.tsx";
import { deletionSummary } from "#web/features/refs/ref-deletion.ts";
import type { RefEditing } from "#web/features/refs/ref-editing.ts";

export function RefEditingStatus({
  editing,
}: {
  readonly editing: RefEditing;
}) {
  const { pending } = editing.deletion;
  if (pending === undefined) return null;
  const { title, rows } = deletionSummary(pending.deletion);
  return (
    <ConfirmNotice
      notice={pending.deletion.kind === "tag" ? "deleteTag" : "deleteBranch"}
      action="Delete"
      busy={pending.busy ? "Deleting" : undefined}
      key={pending.earlier === undefined ? "ask" : "unmerged"}
      onCancel={editing.deletion.cancel}
      onConfirm={editing.deletion.confirm}
      title={title}
    >
      <ul className="max-h-[40dvh] space-y-1.5 overflow-y-auto text-foreground wrap-anywhere">
        {rows.map(({ name, destinations }) => (
          <li key={name} className="flex items-start justify-between gap-2">
            <span>{name}</span>
            <span className="flex max-w-3/5 flex-none flex-wrap justify-end gap-1">
              {destinations.map((destination) => (
                <span
                  key={destination}
                  className="rounded-control bg-foreground/8 px-1.5 text-meta leading-5"
                >
                  {destination}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {pending.unmerged === undefined ||
      pending.unmerged.length === 0 ? null : (
        <p className="mt-1">
          {pending.deletion.kind === "branch" &&
          pending.deletion.branches.length === 1
            ? "Its commits exist nowhere else."
            : "Some of their commits exist nowhere else."}
        </p>
      )}
    </ConfirmNotice>
  );
}
