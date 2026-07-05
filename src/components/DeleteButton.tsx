"use client";

import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useAsyncAction } from "@/hooks/useAsyncAction";

/** Generic DELETE-an-entity button. Reused by announcements, shopping, bills. */
export default function DeleteButton({
  endpoint,
  label = "Delete",
  confirm: confirmMessage,
  className,
}: {
  endpoint: string;
  label?: string;
  confirm?: string;
  className?: string;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const { run, busy, error } = useAsyncAction("Couldn't delete that");

  async function onClick() {
    if (busy) return;
    if (
      confirmMessage &&
      !(await confirm({ message: confirmMessage, confirmLabel: label, destructive: true }))
    ) {
      return;
    }
    const ok = await run(() => fetch(endpoint, { method: "DELETE" }));
    if (ok) router.refresh();
  }

  return (
    <button
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      className={
        className ??
        "shrink-0 text-sm text-faint transition hover:text-danger disabled:opacity-50"
      }
    >
      {busy ? "…" : error ? "Retry" : label}
    </button>
  );
}
