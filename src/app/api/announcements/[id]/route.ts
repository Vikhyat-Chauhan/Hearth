// DELETE /api/announcements/[id] — remove a message. The author or the
// household admin may delete it.
import { sql } from "@/db";
import { getUser } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/household";
import { ok, unauthorized, forbidden, notFound, withErrorHandling, idFromUrl } from "@/lib/api";

export const DELETE = withErrorHandling(async (req: Request) => {
  const user = await getUser();
  if (!user) return unauthorized();

  const id = idFromUrl(req);

  const [row] = await sql<{ authorId: string; householdId: string }[]>`
    select author_id, household_id from announcements where id = ${id} limit 1
  `;
  if (!row) return notFound("Announcement not found");

  const allowed = row.authorId === user.id || (await isAdmin(user.id, row.householdId));
  if (!allowed) return forbidden("Only the author or the household admin can delete this");

  await sql`delete from announcements where id = ${id}`;
  return ok({ id, deleted: true });
});
