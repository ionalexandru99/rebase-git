import { IconChevronDown } from "@tabler/icons-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  ConflictFile,
  WholeFileChoice,
} from "#contracts/repository-conflicts/repository-conflicts.contract.ts";
import { Button } from "#web/components/ui/button.tsx";
import { Confirmation } from "#web/components/ui/confirmation.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";

const choiceLabels: Record<WholeFileChoice, string> = {
  current: "Use current",
  incoming: "Use incoming",
  delete: "Keep deletion",
};

const choiceOrder = ["current", "incoming", "delete"] as const;

export function WholeFileMenu({
  file,
  disabled,
  onChoose,
}: {
  readonly file: ConflictFile;
  readonly disabled: boolean;
  readonly onChoose: (choice: WholeFileChoice) => void;
}) {
  const [pending, setPending] = useState<WholeFileChoice | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const offered = choiceOrder.filter((choice) => file.choices.includes(choice));
  if (offered.length === 0) return null;
  if (pending !== null)
    return (
      <Confirmation
        className="min-w-0 [&>p]:basis-auto"
        title={
          pending === "delete"
            ? `Delete ${file.path} and stage the deletion?`
            : `Discard edits to ${file.path} and stage the file?`
        }
        action={choiceLabels[pending]}
        disabled={disabled}
        onCancel={() => {
          flushSync(() => setPending(null));
          trigger.current?.focus();
        }}
        onConfirm={() => {
          setPending(null);
          onChoose(pending);
        }}
      />
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={trigger}
        render={<Button size="xs" variant="ghost" />}
        disabled={disabled}
      >
        Whole file
        <IconChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent finalFocus={() => trigger.current ?? false}>
        {offered.map((choice) => (
          <DropdownMenuItem key={choice} onClick={() => setPending(choice)}>
            {choiceLabels[choice]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
