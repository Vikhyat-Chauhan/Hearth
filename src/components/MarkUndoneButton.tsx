"use client";

import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export default function MarkUndoneButton({
  choreId,
  occurrenceDate,
}: {
  choreId: string;
  occurrenceDate: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { run, busy, error } = useAsyncAction("Couldn't mark it undone");

  async function unmark() {
    if (busy) return;
    const ok = await run(() =>
      fetch("/api/chore-logs", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choreId, occurrenceDate }),
      }),
    );
    if (ok) {
      toast("Marked undone");
      router.refresh();
    }
  }

  return (
    <Button variant="secondary" size="sm" onClick={unmark} disabled={busy}>
      {busy ? "Undoing…" : error ? "Retry" : "Mark undone"}
    </Button>
  );
}
