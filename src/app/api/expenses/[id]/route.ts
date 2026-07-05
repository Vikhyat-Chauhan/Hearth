// DELETE /api/expenses/[id] — remove an expense (its splits cascade).
// Any member of the expense's household may delete it.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { isMember } from "@/lib/household";
import { ok, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);

  const [row] = await sql<{ householdId: string }[]>`
    select household_id from expenses where id = ${id} limit 1
  `;
  if (!row) return notFound("Expense not found");

  if (!(await isMember(user.id, row.householdId))) {
    return forbidden("Only household members can delete this expense");
  }

  await sql`delete from expenses where id = ${id}`;
  return ok({ id, deleted: true });
});
