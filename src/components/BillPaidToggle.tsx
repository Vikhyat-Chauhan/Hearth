"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export default function BillPaidToggle({
  billId,
  paid,
}: {
  billId: string;
  paid: boolean;
}) {
  const router = useRouter();
  const { run, busy } = useAsyncAction("Couldn't update the bill");
  const [isPaid, setIsPaid] = useState(paid);

  async function toggle() {
    if (busy) return;
    const next = !isPaid;
    setIsPaid(next); // optimistic
    const ok = await run(() =>
      fetch(`/api/bills/${billId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid: next }),
      }),
    );
    if (ok) router.refresh();
    else setIsPaid(!next);
  }

  return (
    <button
      onClick={toggle}
      disabled={busy}
      className={`shrink-0 rounded-lg border px-3 py-1 text-sm font-medium transition disabled:opacity-50 ${
        isPaid
          ? "border-success/40 bg-success-soft text-success hover:bg-success-soft/70"
          : "border-line text-muted hover:bg-surface-2"
      }`}
    >
      {isPaid ? "✓ Paid" : "Mark paid"}
    </button>
  );
}
