// POST /api/calendar/backfill — create/refresh the current user's Google Calendar
// events for every chore already assigned to them. Used after a member connects
// Google later. Best-effort and idempotent (CalendarLink upsert per chore/user).
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { syncChoreToAssignees } from "@/lib/chore-sync";
import { ensureWatch } from "@/lib/calendar-twoway";
import { getGoogleRefreshToken } from "@/lib/profile";
import { ok, unauthorized, badRequest, withErrorHandling } from "@/lib/api";

export const POST = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  // Must have Google connected (a stored refresh token) to write events.
  const tokenEnc = await getGoogleRefreshToken(user.id);
  if (!tokenEnc) {
    return badRequest("Connect Google Calendar first, then try again");
  }

  const assigned = await sql<
    {
      id: string;
      title: string;
      description: string | null;
      rrule: string;
      scheduleFrom: string | null;
      createdAt: Date;
    }[]
  >`
    select c.id, c.title, c.description, c.rrule, c.schedule_from, c.created_at
    from chores c
    inner join chore_assignments ca on ca.chore_id = c.id
    where ca.user_id = ${user.id} and c.active = true
  `;

  for (const chore of assigned) {
    await syncChoreToAssignees(chore, [user.id]);
  }

  // Two-way sync is on by default — arm a watch channel for users who connected
  // Google before it became automatic. Best-effort; never fails the backfill.
  try {
    const origin = new URL(req.url).origin;
    await ensureWatch(user.id, `${origin}/api/calendar/webhook`);
  } catch (err) {
    console.error("[calendar/backfill] auto-enable two-way sync failed:", err);
  }

  const linkCount = await sql<{ id: string }[]>`
    select id from calendar_links where user_id = ${user.id}
  `;

  return ok({ assigned: assigned.length, synced: linkCount.length });
});
