import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { notificationPrefsSchema, parseBody } from "@/lib/validation";
import { toISODate } from "@/lib/recurrence";

// --- Validation (no DB) ----------------------------------------------------
describe("notificationPrefsSchema", () => {
  it("accepts a single boolean preference", () => {
    expect(parseBody(notificationPrefsSchema, { notifyChores: false }).success).toBe(true);
    expect(parseBody(notificationPrefsSchema, { notifyAnnouncements: true }).success).toBe(true);
  });

  it("rejects a non-boolean value", () => {
    expect(parseBody(notificationPrefsSchema, { notifyChores: "yes" }).success).toBe(false);
  });

  it("rejects an empty payload (nothing to update)", () => {
    expect(parseBody(notificationPrefsSchema, {}).success).toBe(false);
  });
});

// --- Cron route auth (no DB; 401 paths return before any query) ------------
describe("GET /api/cron/due-chores auth", () => {
  it("returns 401 without the correct bearer token", async () => {
    process.env.CRON_SECRET = "test-secret";
    const { GET } = await import("@/app/api/cron/due-chores/route");
    const res = await GET(new Request("http://localhost/api/cron/due-chores"));
    expect(res.status).toBe(401);

    const wrong = await GET(
      new Request("http://localhost/api/cron/due-chores", {
        headers: { authorization: "Bearer nope" },
      }),
    );
    expect(wrong.status).toBe(401);
  });
});

// --- Recipient/digest logic (DB-backed) ------------------------------------
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("notification recipients & digests", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("announcement recipients exclude the author and opted-out members", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { recipientsForAnnouncement } = await import("@/lib/notifications");

    const author = randomUUID();
    const optedIn = randomUUID();
    const optedOut = randomUUID();
    profileIds.push(author, optedIn, optedOut);
    await sql`
      insert into profiles ${sql(
        [
          { id: author, email: `author-${author}@test.dev`, name: "Author", notifyAnnouncements: true },
          { id: optedIn, email: `in-${optedIn}@test.dev`, name: "In", notifyAnnouncements: true },
          { id: optedOut, email: `out-${optedOut}@test.dev`, name: "Out", notifyAnnouncements: false },
        ],
        "id",
        "email",
        "name",
        "notifyAnnouncements",
      )}
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Notify House"}, ${author}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships ${sql(
        [
          { householdId: hh.id, userId: author, role: "admin" },
          { householdId: hh.id, userId: optedIn, role: "member" },
          { householdId: hh.id, userId: optedOut, role: "member" },
        ],
        "householdId",
        "userId",
        "role",
      )}
    `;

    const recipients = await recipientsForAnnouncement(hh.id, author);
    const emails = recipients.map((r) => r.email);
    expect(emails).toContain(`in-${optedIn}@test.dev`);
    expect(emails).not.toContain(`author-${author}@test.dev`); // author excluded
    expect(emails).not.toContain(`out-${optedOut}@test.dev`); // opted out
  });

  it("due digest groups today's undone chores and skips done / opted-out", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { dueChoreDigests } = await import("@/lib/notifications");

    const today = toISODate(new Date());
    const wantsEmail = randomUUID();
    const optedOut = randomUUID();
    profileIds.push(wantsEmail, optedOut);
    await sql`
      insert into profiles ${sql(
        [
          { id: wantsEmail, email: `due-${wantsEmail}@test.dev`, name: "Due Dan", notifyChores: true },
          { id: optedOut, email: `noemail-${optedOut}@test.dev`, name: "Quiet", notifyChores: false },
        ],
        "id",
        "email",
        "name",
        "notifyChores",
      )}
    `;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Chore House"}, ${wantsEmail}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`
      insert into memberships ${sql(
        [
          { householdId: hh.id, userId: wantsEmail, role: "admin" },
          { householdId: hh.id, userId: optedOut, role: "member" },
        ],
        "householdId",
        "userId",
        "role",
      )}
    `;

    // Three daily chores anchored today → all due today.
    const [dueChore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Take out trash"}, ${"FREQ=DAILY"}, ${today}, ${wantsEmail})
      returning id
    `;
    const [doneChore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Already done"}, ${"FREQ=DAILY"}, ${today}, ${wantsEmail})
      returning id
    `;
    const [optedOutChore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Quiet chore"}, ${"FREQ=DAILY"}, ${today}, ${wantsEmail})
      returning id
    `;

    await sql`
      insert into chore_assignments ${sql(
        [
          { choreId: dueChore.id, userId: wantsEmail },
          { choreId: doneChore.id, userId: wantsEmail },
          { choreId: optedOutChore.id, userId: optedOut },
        ],
        "choreId",
        "userId",
      )}
    `;
    // doneChore already logged for today → excluded.
    await sql`insert into chore_logs (chore_id, user_id, occurrence_date) values (${doneChore.id}, ${wantsEmail}, ${today})`;

    const digests = await dueChoreDigests();
    const mine = digests.find((d) => d.email === `due-${wantsEmail}@test.dev`);
    expect(mine).toBeDefined();
    expect(mine!.titles).toContain("Take out trash");
    expect(mine!.titles).not.toContain("Already done"); // done today

    // Opted-out member gets no digest at all.
    expect(digests.find((d) => d.email === `noemail-${optedOut}@test.dev`)).toBeUndefined();
  });

  it("surfaces overdue occurrences and clears them once marked done", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { dueChoreDigests } = await import("@/lib/notifications");

    const user = randomUUID();
    profileIds.push(user);
    await sql`insert into profiles (id, email, name) values (${user}, ${`od-${user}@test.dev`}, ${"Owen Overdue"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Overdue House"}, ${user}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${user}, ${"admin"})`;

    // Weekly chore anchored 6 days ago: its only occurrence in the window is 6 days
    // back (the next falls a day in the future), so it's overdue and nothing is due
    // today for this user.
    const sixAgo = toISODate(new Date(Date.now() - 6 * 86400000));
    const [chore] = await sql<{ id: string }[]>`
      insert into chores (household_id, title, rrule, schedule_from, created_by)
      values (${hh.id}, ${"Water plants"}, ${"FREQ=WEEKLY"}, ${sixAgo}, ${user})
      returning id
    `;
    await sql`insert into chore_assignments (chore_id, user_id) values (${chore.id}, ${user})`;

    // Only-overdue members still get a digest, with the chore in `overdue`.
    let digests = await dueChoreDigests();
    let mine = digests.find((d) => d.email === `od-${user}@test.dev`);
    expect(mine).toBeDefined();
    expect(mine!.titles).not.toContain("Water plants"); // not due today
    const od = mine!.overdue.find((o) => o.title === "Water plants");
    expect(od).toBeDefined();
    expect(od!.oldestDate).toBe(sixAgo);
    expect(od!.count).toBe(1);

    // Marking that missed occurrence done clears it from overdue.
    await sql`insert into chore_logs (chore_id, user_id, occurrence_date) values (${chore.id}, ${user}, ${sixAgo})`;
    digests = await dueChoreDigests();
    mine = digests.find((d) => d.email === `od-${user}@test.dev`);
    expect(mine?.overdue.find((o) => o.title === "Water plants")).toBeUndefined();
  });
});
