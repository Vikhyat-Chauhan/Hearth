// Chore → Google Calendar orchestration (server-only). Sits between the chore
// APIs and the raw Calendar boundary (src/lib/calendar.ts), and owns the
// CalendarLink bookkeeping. Best-effort: every per-assignee failure is caught
// and logged so chore persistence is never blocked.

import { sql } from "@/db";
import {
  syncChoreEvent,
  deleteChoreEvent,
  cancelChoreInstance,
  restoreChoreInstance,
} from "@/lib/calendar";
import { firstOccurrence, toISODate } from "@/lib/recurrence";
import { getGoogleRefreshToken } from "@/lib/profile";
import type { Chore, CalendarLink } from "@/lib/types";

/**
 * Create/update the chore's calendar event for each given assignee. Upserts a
 * CalendarLink per (chore, user) when Google returns an event id; assignees who
 * haven't connected Google are simply skipped.
 */
export async function syncChoreToAssignees(
  chore: Pick<Chore, "id" | "title" | "description" | "rrule" | "createdAt" | "scheduleFrom">,
  assigneeIds: string[],
): Promise<void> {
  // Count the recurrence from the chore's effective schedule anchor (moves to the
  // edit date when the recurrence changes); fall back to the creation date.
  const anchor = chore.scheduleFrom ?? toISODate(new Date(chore.createdAt));
  const startDate = firstOccurrence(chore.rrule, anchor);

  for (const userId of assigneeIds) {
    try {
      const tokenEnc = await getGoogleRefreshToken(userId);
      const [link] = await sql<CalendarLink[]>`
        select * from calendar_links
        where chore_id = ${chore.id} and user_id = ${userId}
        limit 1
      `;

      const res = await syncChoreEvent(
        tokenEnc,
        { title: chore.title, description: chore.description, rrule: chore.rrule, startDate },
        link?.externalEventId,
      );
      if (res.status !== "synced") continue;

      if (link) {
        await sql`
          update calendar_links
          set external_event_id = ${res.externalEventId}, last_synced_at = ${new Date()}
          where id = ${link.id}
        `;
      } else {
        await sql`
          insert into calendar_links (user_id, chore_id, provider, external_event_id)
          values (${userId}, ${chore.id}, ${"google"}, ${res.externalEventId})
        `;
      }
    } catch (err) {
      console.error(`[chore-sync] event sync failed for user ${userId}, chore ${chore.id}:`, err);
      // Swallow — chore persists; a later connect/reconcile can repair this.
    }
  }
}

/**
 * Delete the chore's calendar events for the given assignees (or all linked
 * assignees if none specified) and remove their CalendarLink rows.
 */
export async function unsyncChore(choreId: string, userIds?: string[]): Promise<void> {
  const links = await sql<CalendarLink[]>`
    select * from calendar_links where chore_id = ${choreId}
  `;
  const targets = userIds ? links.filter((l) => userIds.includes(l.userId)) : links;

  for (const link of targets) {
    try {
      const tokenEnc = await getGoogleRefreshToken(link.userId);
      await deleteChoreEvent(tokenEnc, link.externalEventId);
    } catch (err) {
      console.error(`[chore-sync] event delete failed for user ${link.userId}, chore ${choreId}:`, err);
    } finally {
      await sql`delete from calendar_links where id = ${link.id}`;
    }
  }
}

/**
 * Run `action` for every assignee linked to `choreId`, best-effort: each
 * per-assignee failure is caught and logged under `label`, never thrown.
 */
async function forEachLink(
  choreId: string,
  label: string,
  action: (link: CalendarLink, tokenEnc: string | null) => Promise<void>,
): Promise<void> {
  const links = await sql<CalendarLink[]>`select * from calendar_links where chore_id = ${choreId}`;
  for (const link of links) {
    try {
      const tokenEnc = await getGoogleRefreshToken(link.userId);
      await action(link, tokenEnc);
    } catch (err) {
      console.error(`[chore-sync] ${label} failed for user ${link.userId}, chore ${choreId}:`, err);
    }
  }
}

/**
 * Cancel a single occurrence on every assignee's calendar — called when an
 * assignee marks that occurrence done (shared completion). The recurring event
 * and its CalendarLink stay; only that one instance is removed.
 */
export async function cancelOccurrenceOnCalendars(
  choreId: string,
  occurrenceDate: string,
): Promise<void> {
  await forEachLink(choreId, `instance cancel @ ${occurrenceDate}`, (link, tokenEnc) =>
    cancelChoreInstance(tokenEnc, link.externalEventId, occurrenceDate),
  );
}

/**
 * Restore a single occurrence on every assignee's calendar — the inverse of
 * `cancelOccurrenceOnCalendars`, called when an assignee marks that occurrence
 * undone.
 */
export async function restoreOccurrenceOnCalendars(
  choreId: string,
  occurrenceDate: string,
): Promise<void> {
  await forEachLink(choreId, `instance restore @ ${occurrenceDate}`, (link, tokenEnc) =>
    restoreChoreInstance(tokenEnc, link.externalEventId, occurrenceDate),
  );
}
