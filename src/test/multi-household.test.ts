import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("multiple households per user", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("lists all memberships and defaults the active household to the most recent", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode, listUserHouseholds, getHouseholdContext } = await import("@/lib/household");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`mh-${uid}@test.dev`}, ${"Nomad"})`;

    // First household (joined earlier).
    const [h1] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"House One"}, ${uid}, ${generateInviteCode()})
      returning *
    `;
    householdIds.push(h1.id);
    await sql`insert into memberships (household_id, user_id, role) values (${h1.id}, ${uid}, ${"admin"})`;

    // Second household, joined later → should be the most-recent default.
    const [h2] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"House Two"}, ${uid}, ${generateInviteCode()})
      returning *
    `;
    householdIds.push(h2.id);
    await sql`insert into memberships (household_id, user_id, role) values (${h2.id}, ${uid}, ${"member"})`;

    const list = await listUserHouseholds(uid);
    expect(list).toHaveLength(2);
    expect(list.map((h) => h.id).sort()).toEqual([h1.id, h2.id].sort());

    // No active cookie in unit scope → falls back to the most recent membership.
    const ctx = await getHouseholdContext(uid);
    expect(ctx?.household.id).toBe(h2.id);
  });
});
