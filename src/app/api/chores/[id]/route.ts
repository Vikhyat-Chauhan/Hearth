// PATCH /api/chores/[id] — admin edits a chore (title/description/recurrence/
// assignees), reconciling assignments and calendar events.
// DELETE /api/chores/[id] — admin deletes a chore; cascades + removes events.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { choreUpdateSchema, parseBody } from "@/lib/validation";
import { isAdmin, membersOf } from "@/lib/household";
import { syncChoreToAssignees, unsyncChore } from "@/lib/chore-sync";
import { toISODate, nextAnchorOnEdit, withSchedule } from "@/lib/recurrence";
import { ok, badRequest, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";
import type { Chore } from "@/lib/types";

async function loadChore(choreId: string) {
  const [chore] = await sql<Chore[]>`select * from chores where id = ${choreId} limit 1`;
  return chore ?? null;
}

export const PATCH = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const choreId = idFromUrl(req);
  const chore = await loadChore(choreId);
  if (!chore) return notFound("Chore not found");
  if (!(await isAdmin(user.id, chore.householdId))) {
    return forbidden("Only the household admin can edit chores");
  }

  const result = parseBody(choreUpdateSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);
  const { title, description, rrule, assigneeUserIds } = result.data;

  // Assignees must all be members of the chore's household.
  const memberIds = await membersOf(chore.householdId, assigneeUserIds);
  if (assigneeUserIds.some((id) => !memberIds.has(id))) {
    return badRequest("All assignees must be members of the household");
  }

  const current = await sql<{ userId: string }[]>`
    select user_id from chore_assignments where chore_id = ${choreId}
  `;
  const currentIds = new Set(current.map((c) => c.userId));
  const nextIds = new Set(assigneeUserIds);
  const toAdd = assigneeUserIds.filter((id) => !currentIds.has(id));
  const toRemove = [...currentIds].filter((id) => !nextIds.has(id));

  // Re-anchor the schedule to today ONLY when the recurrence actually changes,
  // so the edit applies from now on (past occurrences untouched) without a
  // trivial title/description edit reshuffling the cadence.
  const scheduleFrom = nextAnchorOnEdit(chore.rrule, chore.scheduleFrom, rrule, toISODate(new Date()));

  const updated = await sql.begin(async (tx) => {
    const [row] = await tx<Chore[]>`
      update chores
      set title = ${withSchedule(title, rrule)}, description = ${description ?? null}, rrule = ${rrule}, schedule_from = ${scheduleFrom}
      where id = ${choreId}
      returning *
    `;
    if (toRemove.length) {
      await tx`
        delete from chore_assignments
        where chore_id = ${choreId} and user_id in ${tx(toRemove)}
      `;
    }
    if (toAdd.length) {
      await tx`
        insert into chore_assignments ${tx(
          toAdd.map((userId) => ({ choreId, userId })),
          "choreId",
          "userId",
        )}
      `;
    }
    return row;
  });

  // Calendar reconcile (best-effort): drop removed, upsert kept + added.
  if (toRemove.length) await unsyncChore(choreId, toRemove);
  await syncChoreToAssignees(updated, assigneeUserIds);

  return ok(updated);
});

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const choreId = idFromUrl(req);
  const chore = await loadChore(choreId);
  if (!chore) return notFound("Chore not found");
  if (!(await isAdmin(user.id, chore.householdId))) {
    return forbidden("Only the household admin can delete chores");
  }

  // Remove calendar events + links first, then delete (cascades assignments/logs).
  await unsyncChore(choreId);
  await sql`delete from chores where id = ${choreId}`;

  return ok({ id: choreId, deleted: true });
});
