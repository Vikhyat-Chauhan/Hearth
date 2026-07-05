// POST /api/households/active — switch which household is active for the current
// user (multi-household support). Stores the choice in a cookie that
// getHouseholdContext reads. The user must be a member of the target household.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { householdActiveSchema, parseBody } from "@/lib/validation";
import { isMember, setActiveHouseholdCookie } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, notFound, withErrorHandling } from "@/lib/api";

export const POST = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(householdActiveSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { householdId } = result.data;

  const [exists] = await sql`select id from households where id = ${householdId} limit 1`;
  if (!exists) return notFound("Household not found");

  if (!(await isMember(user.id, householdId))) {
    return forbidden("You can only switch to a household you belong to");
  }

  const res = ok({ activeHouseholdId: householdId });
  setActiveHouseholdCookie(res, householdId);
  return res;
});
