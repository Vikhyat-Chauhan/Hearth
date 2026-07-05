"use client";

import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export default function DeleteHouseholdButton({
  householdId,
  householdName,
  memberCount,
}: {
  householdId: string;
  householdName: string;
  memberCount: number;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { run, busy } = useAsyncAction("Couldn't delete the household");

  async function remove() {
    if (busy) return;
    const others = memberCount - 1;
    const confirmed = await confirm({
      title: `Delete ${householdName}?`,
      message:
        `This permanently removes the household and ALL of its data — chores, shopping list, bills, expenses, and the message board — for ${
          others > 0 ? `all ${memberCount} members` : "you"
        }. This cannot be undone.`,
      confirmLabel: "Delete household",
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await run(() =>
      fetch("/api/households", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ householdId }),
      }),
    );
    if (ok) {
      toast(`${householdName} deleted`);
      router.push("/");
      router.refresh();
    }
  }

  return (
    <Button variant="danger" size="sm" onClick={remove} disabled={busy}>
      {busy ? "Deleting…" : "Delete household"}
    </Button>
  );
}
