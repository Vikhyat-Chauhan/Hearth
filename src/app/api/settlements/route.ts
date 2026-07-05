// POST /api/settlements — record a direct payment from one member to another,
// reducing their balance. Any member may record one; both parties must belong
// to the household.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { settlementCreateSchema, parseBody } from "@/lib/validation";
import { isMember, membersOf } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, withErrorHandling } from "@/lib/api";

export const POST = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(settlementCreateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { householdId, fromUserId, toUserId, amountCents } = result.data;

  if (!(await isMember(user.id, householdId))) {
    return forbidden("Only household members can record settlements");
  }

  const memberIds = await membersOf(householdId, [fromUserId, toUserId]);
  if (!memberIds.has(fromUserId) || !memberIds.has(toUserId)) {
    return badRequest("Both parties must be household members");
  }

  const [created] = await sql`
    insert into settlements (household_id, from_user_id, to_user_id, amount_cents, created_by)
    values (${householdId}, ${fromUserId}, ${toUserId}, ${amountCents}, ${user.id})
    returning *
  `;

  return ok(created, 201);
});
