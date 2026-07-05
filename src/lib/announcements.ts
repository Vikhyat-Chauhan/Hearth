// Announcements read model (server-only): the message board for a household,
// newest first, with each author's display name/email joined in.

import { sql } from "@/db";

export interface AnnouncementView {
  id: string;
  authorId: string;
  authorName: string | null;
  authorEmail: string;
  isAnonymous: boolean;
  body: string;
  createdAt: Date;
}

/** All announcements for a household, newest first, with author info.
 * Anonymous posts keep authorId (for the author's own delete right) but their
 * name/email are stripped so identity can't leak through this view. */
export async function listAnnouncements(householdId: string): Promise<AnnouncementView[]> {
  const rows = await sql<AnnouncementView[]>`
    select
      a.id,
      a.author_id,
      p.name as author_name,
      p.email as author_email,
      a.is_anonymous,
      a.body,
      a.created_at
    from announcements a
    inner join profiles p on a.author_id = p.id
    where a.household_id = ${householdId}
    order by a.created_at desc
  `;
  return rows.map((r) =>
    r.isAnonymous ? { ...r, authorName: null, authorEmail: "" } : r,
  );
}
