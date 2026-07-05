import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { announcementCreateSchema, parseBody } from "@/lib/validation";

// Validation failure path needs no DB.
describe("announcement validation", () => {
  it("rejects an empty message body", () => {
    const r = parseBody(announcementCreateSchema, { householdId: randomUUID(), body: "  " });
    expect(r.success).toBe(false);
  });

  it("accepts a valid message", () => {
    const r = parseBody(announcementCreateSchema, { householdId: randomUUID(), body: "Hi all" });
    expect(r.success).toBe(true);
  });

  it("defaults isAnonymous to false when omitted", () => {
    const r = parseBody(announcementCreateSchema, { householdId: randomUUID(), body: "Hi" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.isAnonymous).toBe(false);
  });

  it("accepts isAnonymous true and rejects a non-boolean", () => {
    expect(parseBody(announcementCreateSchema, { householdId: randomUUID(), body: "Hi", isAnonymous: true }).success).toBe(true);
    expect(parseBody(announcementCreateSchema, { householdId: randomUUID(), body: "Hi", isAnonymous: "yes" }).success).toBe(false);
  });
});

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const householdIds: string[] = [];

describe.skipIf(!hasDb)("announcements read model", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (householdIds.length) await sql`delete from households where id in ${sql(householdIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("persists an announcement and lists it newest-first with author info", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { listAnnouncements } = await import("@/lib/announcements");

    const authorId = randomUUID();
    profileIds.push(authorId);
    await sql`insert into profiles (id, email, name) values (${authorId}, ${`a-${authorId}@test.dev`}, ${"Poster"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Board House"}, ${authorId}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${authorId}, ${"admin"})`;

    await sql`insert into announcements (household_id, author_id, body) values (${hh.id}, ${authorId}, ${"First post"})`;
    await sql`insert into announcements (household_id, author_id, body) values (${hh.id}, ${authorId}, ${"Second post"})`;

    const list = await listAnnouncements(hh.id);
    expect(list).toHaveLength(2);
    expect(list[0].body).toBe("Second post"); // newest first
    expect(list[0].authorName).toBe("Poster");
  });

  it("hides the author name for anonymous posts but keeps it for normal ones", async () => {
    const { sql } = await import("@/db");
    const { generateInviteCode } = await import("@/lib/household");
    const { listAnnouncements } = await import("@/lib/announcements");

    const authorId = randomUUID();
    profileIds.push(authorId);
    await sql`insert into profiles (id, email, name) values (${authorId}, ${`anon-${authorId}@test.dev`}, ${"Secret Poster"})`;

    const [hh] = await sql<{ id: string }[]>`
      insert into households (name, admin_user_id, invite_code)
      values (${"Anon House"}, ${authorId}, ${generateInviteCode()})
      returning id
    `;
    householdIds.push(hh.id);
    await sql`insert into memberships (household_id, user_id, role) values (${hh.id}, ${authorId}, ${"admin"})`;

    await sql`insert into announcements (household_id, author_id, body, is_anonymous) values (${hh.id}, ${authorId}, ${"Signed"}, ${false})`;
    await sql`insert into announcements (household_id, author_id, body, is_anonymous) values (${hh.id}, ${authorId}, ${"Hidden"}, ${true})`;

    const list = await listAnnouncements(hh.id);
    const anon = list.find((a) => a.body === "Hidden")!;
    const signed = list.find((a) => a.body === "Signed")!;

    // Anonymous: name/email stripped, but authorId retained for delete rights.
    expect(anon.isAnonymous).toBe(true);
    expect(anon.authorName).toBeNull();
    expect(anon.authorEmail).toBe("");
    expect(anon.authorId).toBe(authorId);

    // Normal post still shows the author.
    expect(signed.isAnonymous).toBe(false);
    expect(signed.authorName).toBe("Secret Poster");
  });
});
