import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

// Integration: runs locally (DATABASE_URL from .env.local); skips in CI.
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("chore create + calendar sync", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("persists chore + assignments and skips calendar for unconnected assignees", async () => {
    const { sql } = await import("@/db");
    const { syncChoreToAssignees } = await import("@/lib/chore-sync");
    const { generateInviteCode } = await import("@/lib/household");

    const adminId = randomUUID();
    const m1 = randomUUID();
    profileIds.push(adminId, m1);
    await sql`
      insert into profiles (id, email, name)
      values
        (${adminId}, ${`a-${adminId}@test.dev`}, ${"Admin"}),
        (${m1}, ${`m-${m1}@test.dev`}, ${"Mate"})
    `;
    // No googleRefreshTokenEnc → calendar sync must skip, not error.

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Chore House"}, ${adminId}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships (household_id, user_id, role)
      values
        (${hh.id}, ${adminId}, ${"admin"}),
        (${hh.id}, ${m1}, ${"member"})
    `;

    const [chore] = await sql<
      { id: string; householdId: string; title: string; description: string | null; rrule: string; scheduleFrom: string | null; createdBy: string; active: boolean; createdAt: Date }[]
    >`
      insert into chores (household_id, title, description, rrule, created_by)
      values (${hh.id}, ${"Take out trash"}, ${null}, ${"FREQ=WEEKLY;BYDAY=MO"}, ${adminId})
      returning *
    `;
    await sql`
      insert into chore_assignments (chore_id, user_id)
      values (${chore.id}, ${adminId}), (${chore.id}, ${m1})
    `;

    // Best-effort sync: no tokens → no links, and crucially no throw.
    await syncChoreToAssignees(chore, [adminId, m1]);

    const assignments = await sql`select * from chore_assignments where chore_id = ${chore.id}`;
    expect(assignments).toHaveLength(2);

    const links = await sql`select * from calendar_links where chore_id = ${chore.id}`;
    expect(links).toHaveLength(0); // skipped — neither assignee connected Google
  });
});
