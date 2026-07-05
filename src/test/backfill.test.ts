import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Mock auth and the Google Calendar boundary (no real network).
vi.mock("@/lib/supabase/server", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/calendar", () => ({
  syncChoreEvent: vi.fn().mockResolvedValue({ status: "synced", externalEventId: "evt_test" }),
  deleteChoreEvent: vi.fn().mockResolvedValue(undefined),
}));

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

const req = () => new Request("http://localhost/api/calendar/backfill", { method: "POST" });

describe.skipIf(!hasDb)("connect Google later — backfill", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("rejects when not connected, and backfills CalendarLinks when connected", async () => {
    const { sql } = await import("@/db");
    const { getUser } = await import("@/lib/supabase/server");
    const { POST } = await import("@/app/api/calendar/backfill/route");
    const { generateInviteCode } = await import("@/lib/household");

    const connectedUser = randomUUID();
    const unconnectedUser = randomUUID();
    profileIds.push(connectedUser, unconnectedUser);
    await sql`
      insert into profiles (id, email, name, google_refresh_token_enc) values
      (${connectedUser}, ${`c-${connectedUser}@t.dev`}, ${"C"}, ${"enc-token"}),
      (${unconnectedUser}, ${`u-${unconnectedUser}@t.dev`}, ${"U"}, ${null})
    `;
    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Backfill House"}, ${connectedUser}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${connectedUser}, ${"admin"})`;
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Trash"}, ${"FREQ=WEEKLY;BYDAY=MO"}, ${connectedUser})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${connectedUser})`;

    const mocked = getUser as unknown as ReturnType<typeof vi.fn>;

    // Unconnected → 400, no link.
    mocked.mockResolvedValue({ id: unconnectedUser });
    expect((await POST(req())).status).toBe(400);

    // Connected → 200, a CalendarLink created for the assigned chore.
    mocked.mockResolvedValue({ id: connectedUser });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.synced).toBeGreaterThanOrEqual(1);

    const links = await sql<{ externalEventId: string }[]>`
      select external_event_id from calendar_links where user_id = ${connectedUser} and chore_id = ${chore.id}
    `;
    expect(links).toHaveLength(1);
    expect(links[0].externalEventId).toBe("evt_test");
  });
});
