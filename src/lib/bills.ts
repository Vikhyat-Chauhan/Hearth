// Bills read model (server-only): tracked utilities/bills for a household.
// Unpaid first, then by due date (nulls last), then newest.

import { sql } from "@/db";

export interface BillView {
  id: string;
  title: string;
  amountCents: number;
  dueDate: string | null;
  paid: boolean;
  createdBy: string;
  createdAt: Date;
}

/** All bills for a household: unpaid first, then soonest due date. */
export async function listBills(householdId: string): Promise<BillView[]> {
  return sql<BillView[]>`
    select id, title, amount_cents, due_date, paid, created_by, created_at
    from bills
    where household_id = ${householdId}
    order by paid asc, due_date asc, created_at desc
  `;
}
