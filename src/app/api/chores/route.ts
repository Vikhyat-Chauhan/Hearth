// POST /api/chores — admin creates & assigns a chore (single or shared) with an
// RRULE recurrence, then syncs it to each connected assignee's Google Calendar.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { choreCreateSchema, parseBody } from "@/lib/validation";
import { isAdmin, membersOf } from "@/lib/household";
import { syncChoreToAssignees } from "@/lib/chore-sync";
import { toISODate, withSchedule } from "@/lib/recurrence";
import { ok, badRequest, unauthorized, forbidden, withErrorHandling } from "@/lib/api";
import type { Chore } from "@/lib/types";

export const POST = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(choreCreateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { householdId, title, description, rrule, startDate, assigneeUserIds } = result.data;

  if (!(await isAdmin(user.id, householdId))) {
    return forbidden("Only the household admin can create chores");
  }

  // Every assignee must be a member of this household.
  const memberIds = await membersOf(householdId, assigneeUserIds);
  const invalid = assigneeUserIds.filter((id) => !memberIds.has(id));
  if (invalid.length > 0) {
    return badRequest("All assignees must be members of the household");
  }

  const chore = await sql.begin(async (tx) => {
    const [created] = await tx<Chore[]>`
      insert into chores (household_id, title, description, rrule, schedule_from, created_by)
      values (
        ${householdId},
        -- Bake the schedule into the name so chores are self-describing.
        ${withSchedule(title, rrule)},
        ${description ?? null},
        ${rrule},
        -- Anchor the recurrence at the chosen start date (defaults to today);
        -- edits move it forward when the recurrence changes.
        ${startDate ?? toISODate(new Date())},
        ${user.id}
      )
      returning *
    `;
    await tx`
      insert into chore_assignments ${tx(
        assigneeUserIds.map((userId) => ({ choreId: created.id, userId })),
        "choreId",
        "userId",
      )}
    `;
    return created;
  });

  // Best-effort calendar sync (never blocks the response).
  await syncChoreToAssignees(chore, assigneeUserIds);

  return ok(chore, 201);
});
