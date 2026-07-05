// POST /api/households — create a household; the caller becomes its admin.
// DELETE /api/households — the admin deletes the whole household (cascades).
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { householdCreateSchema, householdDeleteSchema, parseBody } from "@/lib/validation";
import { generateInviteCode, isAdmin, setActiveHouseholdCookie, clearActiveHouseholdCookie } from "@/lib/household";
import { unsyncChore } from "@/lib/chore-sync";
import { ok, badRequest, unauthorized, forbidden, withErrorHandling } from "@/lib/api";
import type { Household } from "@/lib/types";

export const POST = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(householdCreateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);

  // Generate an invite code that isn't already taken (retry a few times).
  let inviteCode = generateInviteCode();
  for (let i = 0; i < 5; i++) {
    const clash = await sql<{ id: string }[]>`
      select id from households where invite_code = ${inviteCode} limit 1
    `;
    if (clash.length === 0) break;
    inviteCode = generateInviteCode();
  }

  const household = await sql.begin(async (tx) => {
    const [created] = await tx<Household[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${result.data.name}, ${user.id}, ${inviteCode})
      returning *
    `;
    await tx`
      insert into memberships (household_id, user_id, role)
      values (${created.id}, ${user.id}, 'admin')
    `;
    return created;
  });

  // Make the newly created household the active one.
  const res = ok(household, 201);
  setActiveHouseholdCookie(res, household.id);
  return res;
});

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(householdDeleteSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { householdId } = result.data;

  if (!(await isAdmin(user.id, householdId))) {
    return forbidden("Only the household admin can delete the household");
  }

  // Best-effort: tear down every assignee's calendar events before the rows go.
  // Deleting the household cascades memberships/chores/assignments/logs/links/
  // announcements/shopping/bills/expenses/splits/settlements via DB foreign keys
  // (onDelete: "cascade"), but Google Calendar events are external, so unsync
  // them explicitly here.
  const householdChores = await sql<{ id: string }[]>`
    select id from chores where household_id = ${householdId}
  `;
  for (const c of householdChores) {
    await unsyncChore(c.id); // all assignees' events + CalendarLinks
  }

  await sql`delete from households where id = ${householdId}`;

  // The deleted household can't stay "active"; clear so the next request falls
  // back to the user's most-recent remaining membership (or the empty state).
  const res = ok({ householdId, deleted: true });
  clearActiveHouseholdCookie(res);
  return res;
});
