import { useEffect, useMemo, useState } from "react";
import type { RepositoryChanges } from "#contracts/repository-changes/repository-changes.contract.ts";
import {
  createStoredStore,
  useStoredStore,
} from "#web/platform/store/stored-store.ts";
import { useStore } from "#web/platform/store/use-store.ts";

export interface CommitDraft {
  readonly subject: string;
  readonly description: string;
}

const emptyCommitDraft: CommitDraft = { subject: "", description: "" };

function draftStorageKey(key: string, amendHead: string | null | undefined) {
  const suffix = amendHead ? `:amend:${amendHead}` : "";
  return `rebase:commit-draft:v1:${key}${suffix}`;
}

export function useCommitDraft(
  key: string,
  amendHead: string | null | undefined,
  changes: RepositoryChanges | undefined,
  settled: boolean,
) {
  const storageKey = draftStorageKey(key, amendHead);
  const store = useStoredStore(storageKey, decodeDraft);
  const current = useStore(store);
  const [unsaved, setUnsaved] = useState<Record<string, CommitDraft | null>>(
    {},
  );
  const pending = unsaved[storageKey];
  const stored = pending === undefined ? current : pending;
  const recovery = useStoredStore(
    `rebase:amend-recovery:v1:${key}`,
    decodeHeads,
  );
  const heads = useStore(recovery);
  const head = amendHead ?? changes?.head;
  const edited = Boolean(stored?.subject.trim() || stored?.description.trim());
  useEffect(() => {
    if (!head || (!amendHead && !settled)) return;
    if (amendHead && edited) {
      if (heads[0] !== head)
        recovery.set([head, ...heads.filter((item) => item !== head)]);
    } else if (heads.includes(head)) {
      recovery.set(heads.filter((item) => item !== head));
    }
  }, [amendHead, edited, head, heads, recovery, settled]);
  const interrupted = useMemo(() => {
    if (head === undefined) return;
    for (const previous of heads) {
      if (previous === head) continue;
      const previousKey = draftStorageKey(key, previous);
      if (unsaved[previousKey] === null) continue;
      const draft =
        unsaved[previousKey] ??
        createStoredStore(previousKey, decodeDraft).getSnapshot();
      if (draft)
        return {
          head: previous,
          unsaved: Boolean(unsaved[previousKey]),
          message: [draft.subject, draft.description]
            .filter(Boolean)
            .join("\n\n"),
        };
    }
  }, [head, heads, key, unsaved]);
  const forget = (previous: string) =>
    recovery.set(recovery.getSnapshot().filter((item) => item !== previous));
  const stopAmend = () => {
    if (amendHead) forget(amendHead);
  };
  const save = (draft: CommitDraft | null) => {
    if (!store.set(draft)) {
      setUnsaved({ ...unsaved, [storageKey]: draft });
    } else if (Object.keys(unsaved).length > 0) {
      recovery.set(recovery.getSnapshot());
      setUnsaved(
        Object.fromEntries(
          Object.entries(unsaved).filter(
            ([otherKey, other]) =>
              otherKey !== storageKey &&
              !createStoredStore(otherKey, decodeDraft).set(other),
          ),
        ),
      );
    }
  };
  return {
    edited,
    warning: pending
      ? "Draft not saved"
      : Object.values(unsaved).includes(null)
        ? "Draft not cleared"
        : "",
    stopAmend,
    notice: interrupted && {
      ...interrupted,
      dismiss: () => forget(interrupted.head),
    },
    draft:
      stored ??
      (amendHead && changes
        ? draftFromMessage(changes.message)
        : emptyCommitDraft),
    edit: save,
    clear: () => {
      save(null);
      stopAmend();
    },
  };
}

function decodeHeads(saved: unknown): string[] {
  return Array.isArray(saved)
    ? saved.filter((head) => typeof head === "string")
    : [];
}

function decodeDraft(saved: unknown): CommitDraft | null {
  if (
    typeof saved !== "object" ||
    saved === null ||
    !("subject" in saved) ||
    !("description" in saved) ||
    typeof saved.subject !== "string" ||
    typeof saved.description !== "string"
  )
    return null;
  return { subject: saved.subject, description: saved.description };
}

export function commitMessage({ subject, description }: CommitDraft) {
  const body = description.trim();
  return subject.trim() + (body ? `\n\n${body}` : "");
}

export function draftFromMessage(message: string): CommitDraft {
  const [subject = "", ...body] = message.split(/\r?\n/);
  return { subject, description: body.join("\n").trimStart() };
}
