// DELETE /api/households/members — admin removes a member from the household.
// Removes the member's chore assignments + calendar events for this household;
// other members' data is untouched. Chore completion logs are kept as history.
import { getUser } from "@/lib/supabase/server";
import { memberRemoveSchema, parseBody } from "@/lib/validation";
import { isAdmin, purgeMemberFromHousehold } from "@/lib/household";
import { ok, badRequest, unauthorized, forbidden, withErrorHandling } from "@/lib/api";

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(memberRemoveSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { householdId, userId } = result.data;

  if (!(await isAdmin(user.id, householdId))) {
    return forbidden("Only the household admin can remove members");
  }
  if (userId === user.id) {
    return badRequest("The admin can't remove themselves");
  }

  // Removes the member's calendar events + assignments for this household's
  // chores, then their membership.
  await purgeMemberFromHousehold(userId, householdId);

  return ok({ householdId, userId, removed: true });
});
