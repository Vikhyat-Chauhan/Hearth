import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const channelIds: string[] = [];

describe.skipIf(!hasDb)("two-way calendar sync", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (channelIds.length) await sql`delete from calendar_channels where channel_id in ${sql(channelIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("maps a watch channel back to its owner", async () => {
    const { sql } = await import("@/db");
    const { channelOwner } = await import("@/lib/calendar-twoway");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`cw-${uid}@test.dev`}, ${"Watcher"})`;

    const channelId = randomUUID();
    channelIds.push(channelId);
    await sql`insert into calendar_channels (user_id, channel_id, resource_id) values (${uid}, ${channelId}, ${"res-123"})`;

    expect(await channelOwner(channelId)).toBe(uid);
    expect(await channelOwner(randomUUID())).toBeNull();
  });

  it("skips reconciliation safely for a user without Google connected (no throw)", async () => {
    const { sql } = await import("@/db");
    const { reconcileUserCalendar, registerWatch } = await import("@/lib/calendar-twoway");

    const uid = randomUUID();
    profileIds.push(uid);
    // No google_refresh_token_enc → not connected.
    await sql`insert into profiles (id, email, name) values (${uid}, ${`cw2-${uid}@test.dev`}, ${"Unlinked"})`;

    // Reconcile is a best-effort no-op (0 removed), never throws.
    expect(await reconcileUserCalendar(uid)).toBe(0);

    // Registering a watch is skipped, not an error.
    const res = await registerWatch(uid, "https://example.com/api/calendar/webhook");
    expect(res.status).toBe("skipped");
  });

  it("ensureWatch no-ops when a live channel already exists, and skips without Google", async () => {
    const { sql } = await import("@/db");
    const { ensureWatch } = await import("@/lib/calendar-twoway");

    // Connected user who already has a non-expired watch channel → "already" (no Google call).
    const uid = randomUUID();
    profileIds.push(uid);
    await sql`
      insert into profiles (id, email, name, google_refresh_token_enc)
      values (${uid}, ${`cw3-${uid}@test.dev`}, ${"Armed"}, ${"enc"})
    `;
    const channelId = randomUUID();
    channelIds.push(channelId);
    await sql`
      insert into calendar_channels (user_id, channel_id, resource_id, expiration)
      values (${uid}, ${channelId}, ${"res-live"}, ${new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)})
    `;
    expect((await ensureWatch(uid, "https://example.com/api/calendar/webhook")).status).toBe("already");

    // User without Google connected → skipped, never throws.
    const uid2 = randomUUID();
    profileIds.push(uid2);
    await sql`insert into profiles (id, email, name) values (${uid2}, ${`cw4-${uid2}@test.dev`}, ${"Unlinked2"})`;
    expect((await ensureWatch(uid2, "https://example.com/api/calendar/webhook")).status).toBe("skipped");
  });
});
