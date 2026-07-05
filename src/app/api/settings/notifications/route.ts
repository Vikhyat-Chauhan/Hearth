// PATCH /api/settings/notifications — update the current user's email-notification
// preferences. Session-protected; a user only ever edits their own profile row.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { notificationPrefsSchema, parseBody } from "@/lib/validation";
import { ok, badRequest, unauthorized, withErrorHandling } from "@/lib/api";

export const PATCH = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const result = parseBody(notificationPrefsSchema, await req.json());
  if (!result.success) return badRequest(result.error, result.issues);

  const { notifyAnnouncements, notifyChores } = result.data;

  // Only touch the columns that were actually provided (partial update) —
  // coalesce falls back to the existing value when a field is omitted.
  const [updated] = await sql<{ notifyAnnouncements: boolean; notifyChores: boolean }[]>`
    update profiles set
      notify_announcements = coalesce(${notifyAnnouncements ?? null}::boolean, notify_announcements),
      notify_chores = coalesce(${notifyChores ?? null}::boolean, notify_chores)
    where id = ${user.id}
    returning notify_announcements, notify_chores
  `;

  return ok(updated);
});
