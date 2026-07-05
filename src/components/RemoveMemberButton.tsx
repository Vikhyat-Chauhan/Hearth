"use client";

import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export default function RemoveMemberButton({
  householdId,
  userId,
  name,
}: {
  householdId: string;
  userId: string;
  name: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { run, busy, error } = useAsyncAction(`Couldn't remove ${name}`);

  async function remove() {
    if (busy) return;
    const confirmed = await confirm({
      title: `Remove ${name}?`,
      message: "Their chore assignments and calendar events will be removed.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await run(() =>
      fetch("/api/households/members", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ householdId, userId }),
      }),
    );
    if (ok) {
      toast(`${name} removed`);
      router.refresh();
    }
  }

  return (
    <button
      onClick={remove}
      disabled={busy}
      aria-label={`Remove ${name}`}
      className="text-xs font-medium text-danger hover:text-danger/80 disabled:opacity-50"
    >
      {busy ? "Removing…" : error ? "Retry" : "Remove"}
    </button>
  );
}
