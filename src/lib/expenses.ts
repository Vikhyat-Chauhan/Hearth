// Expense splitting read model (server-only). An expense is paid by one member
// and split into per-member shares (cents). Settlements are direct payments that
// reduce balances. All money is integer cents; balances are zero-sum.

import { sql } from "@/db";
import { listMembers } from "@/lib/household";
import type { MemberBalance } from "@/lib/types";

export interface ExpenseView {
  id: string;
  description: string;
  amountCents: number;
  paidBy: string;
  createdAt: Date;
  splits: { userId: string; shareCents: number }[];
}

export interface SettlementView {
  id: string;
  fromUserId: string;
  toUserId: string;
  amountCents: number;
  createdAt: Date;
}

/** All expenses for a household, newest first, each with its split shares. */
export async function listExpenses(householdId: string): Promise<ExpenseView[]> {
  const rows = await sql<
    { id: string; description: string; amountCents: number; paidBy: string; createdAt: Date }[]
  >`
    select id, description, amount_cents, paid_by, created_at
    from expenses
    where household_id = ${householdId}
    order by created_at desc
  `;

  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const splitRows = await sql<{ expenseId: string; userId: string; shareCents: number }[]>`
    select expense_id, user_id, share_cents
    from expense_splits
    where expense_id in ${sql(ids)}
  `;

  const byExpense = new Map<string, { userId: string; shareCents: number }[]>();
  for (const s of splitRows) {
    if (!byExpense.has(s.expenseId)) byExpense.set(s.expenseId, []);
    byExpense.get(s.expenseId)!.push({ userId: s.userId, shareCents: s.shareCents });
  }

  return rows.map((r) => ({ ...r, splits: byExpense.get(r.id) ?? [] }));
}

/** Settlements for a household, newest first. */
export async function listSettlements(householdId: string): Promise<SettlementView[]> {
  return sql<{ id: string; fromUserId: string; toUserId: string; amountCents: number; createdAt: Date }[]>`
    select id, from_user_id, to_user_id, amount_cents, created_at
    from settlements
    where household_id = ${householdId}
    order by created_at desc
  `;
}

/**
 * Net balance per member. Positive = others owe them; negative = they owe.
 * Built so the result always sums to zero:
 *  - each split share moves `share` from the ower to the payer
 *  - each settlement moves `amount` from payer (from) toward zero, reducing the receiver (to)
 */
export async function computeBalances(householdId: string): Promise<MemberBalance[]> {
  const members = await listMembers(householdId);
  const net = new Map<string, number>();
  for (const m of members) net.set(m.userId, 0);
  const bump = (userId: string, delta: number) => {
    net.set(userId, (net.get(userId) ?? 0) + delta);
  };

  const expenseRows = await listExpenses(householdId);
  for (const e of expenseRows) {
    for (const s of e.splits) {
      bump(e.paidBy, s.shareCents); // payer is owed this share
      bump(s.userId, -s.shareCents); // this member owes their share
    }
  }

  const settlementRows = await listSettlements(householdId);
  for (const s of settlementRows) {
    bump(s.fromUserId, s.amountCents); // paying down what they owe
    bump(s.toUserId, -s.amountCents); // receiving reduces what they're owed
  }

  return members.map((m) => ({
    userId: m.userId,
    name: m.name,
    email: m.email,
    netCents: net.get(m.userId) ?? 0,
  }));
}
