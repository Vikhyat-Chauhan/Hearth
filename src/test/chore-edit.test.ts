import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("chore edit reconcile + delete cascade", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("reassigns assignees and cascades on delete", async () => {
    const { sql } = await import("@/db");
    const { unsyncChore } = await import("@/lib/chore-sync");
    const { generateInviteCode } = await import("@/lib/household");

    const admin = randomUUID();
    const m1 = randomUUID();
    const m2 = randomUUID();
    profileIds.push(admin, m1, m2);
    await sql`
      insert into profiles (id, email, name)
      values
        (${admin}, ${`a-${admin}@t.dev`}, ${"A"}),
        (${m1}, ${`m1-${m1}@t.dev`}, ${"M1"}),
        (${m2}, ${`m2-${m2}@t.dev`}, ${"M2"})
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Edit House"}, ${admin}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships (household_id, user_id, role)
      values
        (${hh.id}, ${admin}, ${"admin"}),
        (${hh.id}, ${m1}, ${"member"}),
        (${hh.id}, ${m2}, ${"member"})
    `;

    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Vacuum"}, ${"FREQ=WEEKLY;BYDAY=MO"}, ${admin})
      returning id
    `;
    await sql`
      insert into chore_assignments (chore_id, user_id)
      values (${chore.id}, ${admin}), (${chore.id}, ${m1})
    `;
    await sql`
      insert into chore_logs (chore_id, user_id, occurrence_date)
      values (${chore.id}, ${m1}, ${"2026-06-08"})
    `;

    // Edit: reassign from [admin, m1] → [admin, m2].
    await sql`delete from chore_assignments where chore_id = ${chore.id} and user_id in ${sql([m1])}`;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${m2})`;
    await unsyncChore(chore.id, [m1]); // no links (no tokens) — must not throw

    const after = await sql<{ userId: string }[]>`select user_id from chore_assignments where chore_id = ${chore.id}`;
    expect(after.map((a) => a.userId).sort()).toEqual([admin, m2].sort());

    // Delete: cascades assignments + logs.
    await unsyncChore(chore.id);
    await sql`delete from chores where id = ${chore.id}`;

    expect(await sql`select * from chores where id = ${chore.id}`).toHaveLength(0);
    expect(await sql`select * from chore_assignments where chore_id = ${chore.id}`).toHaveLength(0);
    expect(await sql`select * from chore_logs where chore_id = ${chore.id}`).toHaveLength(0);
  });
});
