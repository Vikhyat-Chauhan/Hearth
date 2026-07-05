"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAsyncAction } from "@/hooks/useAsyncAction";

export default function ShoppingToggle({
  itemId,
  checked,
}: {
  itemId: string;
  checked: boolean;
}) {
  const router = useRouter();
  const { run, busy } = useAsyncAction("Couldn't update the item");
  const [isChecked, setIsChecked] = useState(checked);

  async function toggle() {
    if (busy) return;
    const next = !isChecked;
    setIsChecked(next); // optimistic
    const ok = await run(() =>
      fetch(`/api/shopping/${itemId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checked: next }),
      }),
    );
    if (ok) router.refresh();
    else setIsChecked(!next); // revert
  }

  return (
    <input
      type="checkbox"
      checked={isChecked}
      onChange={toggle}
      disabled={busy}
      aria-label={isChecked ? "Mark as not bought" : "Mark as bought"}
      className="h-5 w-5 shrink-0 cursor-pointer rounded border-line text-brand-600 focus:ring-brand-500 disabled:opacity-50"
    />
  );
}
