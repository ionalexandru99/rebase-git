import { useState } from "react";
import type {
  ChangeSection,
  RepositoryChanges,
  ViewedChange,
} from "#contracts/repository-changes/repository-changes.contract.ts";
import type { ShowChangeInput } from "#web/features/working-changes/show-change.ts";

export interface ConflictSelection {
  readonly section: "conflicts";
  readonly path: string;
}

export interface FolderSelection {
  readonly section: ChangeSection;
  readonly folder: string;
}

export type SelectedChange = ViewedChange | ConflictSelection | FolderSelection;

export function viewedChange(
  selection: SelectedChange | null,
): ViewedChange | null {
  return selection === null ||
    selection.section === "conflicts" ||
    "folder" in selection
    ? null
    : selection;
}

export function inFolder(folder: string, path: string) {
  return path.startsWith(folder);
}

export function useChangeSelection(
  changes: RepositoryChanges | undefined,
  conflicted: readonly string[],
  requested: ShowChangeInput | undefined,
) {
  const [selection, setSelection] = useState<SelectedChange | null>(null);
  const [shownRequest, setShownRequest] = useState<ShowChangeInput>();
  if (
    requested !== undefined &&
    requested !== shownRequest &&
    changes !== undefined
  ) {
    setShownRequest(requested);
    const located = locate(changes, conflicted, requested.path);
    if (located !== null) {
      setSelection(located);
      return [located, setSelection] as const;
    }
  }
  const shown =
    selection === null
      ? changes === undefined
        ? null
        : firstChange(changes, conflicted)
      : settled(selection, changes, conflicted);
  if (selection !== shown) setSelection(shown);
  return [shown, setSelection] as const;
}

function firstChange(
  changes: RepositoryChanges,
  conflicted: readonly string[],
): SelectedChange | null {
  const conflict = conflicted[0];
  if (conflict !== undefined) return { section: "conflicts", path: conflict };
  const file = changes.unstaged[0] ?? changes.staged[0];
  if (file === undefined) return null;
  return {
    path: file.path,
    section: changes.unstaged.length > 0 ? "unstaged" : "staged",
  };
}

function locate(
  changes: RepositoryChanges,
  conflicted: readonly string[],
  path: string,
): SelectedChange | null {
  if (conflicted.includes(path)) return { section: "conflicts", path };
  if (changes.unstaged.some((file) => file.path === path))
    return { section: "unstaged", path };
  if (changes.staged.some((file) => file.path === path))
    return { section: "staged", path };
  return null;
}

function settled(
  selection: SelectedChange,
  changes: RepositoryChanges | undefined,
  conflicted: readonly string[],
): SelectedChange | null {
  if (changes === undefined) return selection;
  if ("folder" in selection)
    return changes[selection.section].some((file) =>
      inFolder(selection.folder, file.path),
    )
      ? selection
      : firstChange(changes, conflicted);
  const { path } = selection;
  if (conflicted.includes(path))
    return selection.section === "conflicts"
      ? selection
      : { section: "conflicts", path };
  if (
    selection.section !== "conflicts" &&
    changes[selection.section].some((file) => file.path === path)
  )
    return selection;
  if (changes.staged.some((file) => file.path === path))
    return { section: "staged", path };
  if (changes.unstaged.some((file) => file.path === path))
    return { section: "unstaged", path };
  return firstChange(changes, conflicted);
}
