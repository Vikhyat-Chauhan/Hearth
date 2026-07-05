"use client";

import { useState } from "react";
import { useToast } from "@/components/ui/Toast";

/**
 * Wraps a fetch-based mutation with busy/error state and a failure toast, so
 * callers only write their own success/failure follow-up (revert an optimistic
 * update, router.refresh, redirect) instead of repeating try/catch/finally.
 */
export function useAsyncAction(errorMessage: string) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function run(action: () => Promise<Response>): Promise<boolean> {
    setBusy(true);
    setError(false);
    try {
      const res = await action();
      if (!res.ok) {
        setError(true);
        toast(errorMessage, "error");
        return false;
      }
      return true;
    } catch {
      setError(true);
      toast(errorMessage, "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { run, busy, error };
}
