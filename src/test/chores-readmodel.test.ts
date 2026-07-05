import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

// Integration: runs locally (where .env.local provides DATABASE_URL); skips in CI.
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("my chores read model: co-assignees + schedule anchor", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("names co-assignees (with isSelf) and anchors occurrences on schedule_from", async () => {
    const { sql } = await import("@/db");
    const { getMyChores } = await import("@/lib/chores");
    const { generateInviteCode } = await import("@/lib/household");

    const admin = randomUUID();
    const mate = randomUUID();
    profileIds.push(admin, mate);
    await sql`
      insert into profiles (id, email, name)
      values
        (${admin}, ${`a-${admin}@t.dev`}, ${"Ada"}),
        (${mate}, ${`b-${mate}@t.dev`}, ${"Ben"})
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Read House"}, ${admin}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships (household_id, user_id, role)
      values
        (${hh.id}, ${admin}, ${"admin"}),
        (${hh.id}, ${mate}, ${"member"})
    `;

    // Anchor a few weeks back (as a real create/edit would) so upcoming Mondays
    // fall inside the occurrence horizon; weekly-on-Monday → all occurrences Mondays.
    const back = new Date();
    back.setUTCDate(back.getUTCDate() - 28);
    const scheduleFrom = back.toISOString().slice(0, 10);
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Trash"}, ${"FREQ=WEEKLY;BYDAY=MO"}, ${scheduleFrom}, ${admin})
      returning id
    `;
    await sql`
      insert into chore_assignments (chore_id, user_id)
      values (${chore.id}, ${admin}), (${chore.id}, ${mate})
    `;

    const mine = await getMyChores(admin);
    const row = mine.find((c) => c.id === chore.id);
    expect(row).toBeTruthy();

    // Co-assignee roster: both members, isSelf correct for the viewer.
    const self = row!.assignees.find((a) => a.userId === admin)!;
    const other = row!.assignees.find((a) => a.userId === mate)!;
    expect(self.isSelf).toBe(true);
    expect(other.isSelf).toBe(false);
    expect(other.name).toBe("Ben");

    // Occurrences are computed from the schedule anchor → all Mondays, non-empty.
    expect(row!.occurrences.length).toBeGreaterThan(0);
    for (const occ of row!.occurrences) {
      const [y, m, d] = occ.date.split("-").map(Number);
      expect(new Date(Date.UTC(y, m - 1, d)).getUTCDay()).toBe(1); // Monday
    }
  });
});

describe.skipIf(!hasDb)("all-household chores read model", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("returns every active chore in the household (incl. ones not assigned to the viewer); excludes inactive and other-household chores", async () => {
    const { sql } = await import("@/db");
    const { getHouseholdChores } = await import("@/lib/chores");
    const { generateInviteCode } = await import("@/lib/household");

    const member = randomUUID(); // the viewer — assigned to nothing
    const mate = randomUUID();
    profileIds.push(member, mate);
    await sql`
      insert into profiles (id, email, name)
      values
        (${member}, ${`m-${member}@t.dev`}, ${"Mia"}),
        (${mate}, ${`n-${mate}@t.dev`}, ${"Noah"})
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"All House"}, ${mate}, ${generateInviteCode()})
      returning id
    `;
    const [other] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Other House"}, ${mate}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id, other.id);
    await sql`
      insert into memberships (household_id, user_id, role)
      values
        (${hh.id}, ${member}, ${"member"}),
        (${hh.id}, ${mate}, ${"admin"})
    `;

    // A chore assigned to mate only (NOT the viewer); an inactive chore; and a
    // chore in another household the viewer doesn't belong to.
    const [assigned] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${hh.id}, ${"Dishes"}, ${"FREQ=DAILY"}, ${mate})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${assigned.id}, ${mate})`;
    const [inactive] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, active, created_by)
      values (${hh.id}, ${"Old"}, ${"FREQ=DAILY"}, ${false}, ${mate})
      returning id
    `;
    const [foreign] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, created_by)
      values (${other.id}, ${"Not mine"}, ${"FREQ=DAILY"}, ${mate})
      returning id
    `;

    const all = await getHouseholdChores(member);
    const ids = all.map((c) => c.id);
    expect(ids).toContain(assigned.id); // visible though the viewer isn't an assignee
    expect(ids).not.toContain(inactive.id);
    expect(ids).not.toContain(foreign.id);

    // isSelf is computed for the viewer (who is assigned to nothing here).
    const row = all.find((c) => c.id === assigned.id)!;
    expect(row.assignees.every((a) => !a.isSelf)).toBe(true);
  });

  it("returns [] for a user with no household", async () => {
    const { getHouseholdChores } = await import("@/lib/chores");
    expect(await getHouseholdChores(randomUUID())).toEqual([]);
  });
});

describe.skipIf(!hasDb)("chore history read model: 14-day window by occurrence date", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("expands past occurrences as done/overdue, attributes completions, and excludes ones older than 14 days", async () => {
    const { sql } = await import("@/db");
    const { getChoreHistory } = await import("@/lib/chores");
    const { generateInviteCode } = await import("@/lib/household");

    const admin = randomUUID();
    profileIds.push(admin);
    await sql`insert into profiles (id, email, name) values (${admin}, ${`h-${admin}@t.dev`}, ${"Hana"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"History House"}, ${admin}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${admin}, ${"admin"})`;

    const iso = (daysAgo: number) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - daysAgo);
      return d.toISOString().slice(0, 10);
    };

    // Anchor 25 days back so daily occurrences span the whole 14-day window
    // (and a few days beyond it, to exercise the cutoff).
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Recycling"}, ${"FREQ=DAILY"}, ${iso(25)}, ${admin})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${admin})`;

    const recent = iso(3); // inside the 14-day window
    const old = iso(20); // a real occurrence, but outside the window
    await sql`
      insert into chore_logs (chore_id, user_id, occurrence_date)
      values
        (${chore.id}, ${admin}, ${recent}),
        (${chore.id}, ${admin}, ${old})
    `;

    const mine = await getChoreHistory(admin);
    const ours = mine.filter((h) => h.choreId === chore.id);
    const dates = ours.map((h) => h.date);
    expect(dates).toContain(recent);
    expect(dates).not.toContain(old); // older than 14 days → excluded
    expect(dates).not.toContain(iso(0)); // today is excluded (still forward-looking)

    // The logged occurrence is "done", attributed to the completer.
    const doneEntry = ours.find((h) => h.date === recent)!;
    expect(doneEntry.title).toBe("Recycling");
    expect(doneEntry.status).toBe("done");
    expect(doneEntry.completedByName).toBe("Hana");
    expect(doneEntry.isSelf).toBe(true);
    expect(doneEntry.completedAt).not.toBeNull();

    // An un-logged past occurrence shows as "overdue" with no completer, but is
    // attributed to the chore's assignee(s) so the UI can show who it belongs to.
    const overdueEntry = ours.find((h) => h.date === iso(5))!;
    expect(overdueEntry.status).toBe("overdue");
    expect(overdueEntry.completedById).toBeNull();
    expect(overdueEntry.completedAt).toBeNull();
    expect(overdueEntry.isSelf).toBe(false);
    expect(overdueEntry.assignees.map((a) => a.name)).toContain("Hana");
    expect(overdueEntry.assignees.find((a) => a.name === "Hana")!.isSelf).toBe(true);
  });

  it("treats the passed `today` as the boundary: today is not overdue, the day before is", async () => {
    const { sql } = await import("@/db");
    const { getChoreHistory } = await import("@/lib/chores");
    const { generateInviteCode } = await import("@/lib/household");

    const admin = randomUUID();
    profileIds.push(admin);
    await sql`insert into profiles (id, email, name) values (${admin}, ${`tz-${admin}@t.dev`}, ${"Tess"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"TZ House"}, ${admin}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${admin}, ${"admin"})`;

    const iso = (daysAgo: number) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - daysAgo);
      return d.toISOString().slice(0, 10);
    };

    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Sweep"}, ${"FREQ=DAILY"}, ${iso(10)}, ${admin})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${admin})`;

    // Pretend the viewer's local "today" is 3 days ago. The occurrence on that
    // day must be excluded (still forward-looking), the day before must be overdue.
    const localToday = iso(3);
    const history = await getChoreHistory(admin, 14, localToday);
    const dates = history.filter((h) => h.choreId === chore.id).map((h) => h.date);
    expect(dates).not.toContain(localToday); // == today → not yet past
    const dayBefore = iso(4);
    expect(dates).toContain(dayBefore);
    expect(history.find((h) => h.date === dayBefore)!.status).toBe("overdue");
  });

  it("returns [] for a user with no household", async () => {
    const { getChoreHistory } = await import("@/lib/chores");
    expect(await getChoreHistory(randomUUID())).toEqual([]);
  });
});
