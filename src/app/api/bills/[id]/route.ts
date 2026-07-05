// PATCH /api/bills/[id] — mark a bill paid/unpaid.
// DELETE /api/bills/[id] — remove a bill.
// Any member of the bill's household may do either.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { billUpdateSchema, parseBody } from "@/lib/validation";
import { isMember } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";

async function loadBill(id: string) {
  const [row] = await sql<{ id: string; householdId: string }[]>`
    select id, household_id from bills where id = ${id} limit 1
  `;
  return row ?? null;
}

export const PATCH = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);
  const result = parseBody(billUpdateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);

  const bill = await loadBill(id);
  if (!bill) return notFound("Bill not found");
  if (!(await isMember(user.id, bill.householdId))) {
    return forbidden("Only household members can change this bill");
  }

  const [updated] = await sql`
    update bills set paid = ${result.data.paid} where id = ${id} returning *
  `;

  return ok(updated);
});

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);
  const bill = await loadBill(id);
  if (!bill) return notFound("Bill not found");
  if (!(await isMember(user.id, bill.householdId))) {
    return forbidden("Only household members can remove this bill");
  }

  await sql`delete from bills where id = ${id}`;
  return ok({ id, deleted: true });
});
