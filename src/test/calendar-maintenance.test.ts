import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

// --- Cron route auth (no DB; 401 paths return before any query) ------------
describe("calendar maintenance cron auth", () => {
  it("refresh-channels returns 401 without the correct bearer token", async () => {
    process.env.CRON_SECRET = "test-secret";
    const { GET } = await import("@/app/api/calendar/refresh-channels/route");
    expect((await GET(new Request("http://localhost/api/calendar/refresh-channels"))).status).toBe(401);
    const wrong = await GET(
      new Request("http://localhost/api/calendar/refresh-channels", {
        headers: { authorization: "Bearer nope" },
      }),
    );
    expect(wrong.status).toBe(401);
  });

  it("calendar-cleanup returns 401 without the correct bearer token", async () => {
    process.env.CRON_SECRET = "test-secret";
    const { GET } = await import("@/app/api/cron/calendar-cleanup/route");
    expect((await GET(new Request("http://localhost/api/cron/calendar-cleanup"))).status).toBe(401);
    const wrong = await GET(
      new Request("http://localhost/api/cron/calendar-cleanup", {
        headers: { authorization: "Bearer nope" },
      }),
    );
    expect(wrong.status).toBe(401);
  });
});

// --- refreshExpiringWatches (DB-backed) ------------------------------------
const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const channelIds: string[] = [];

describe.skipIf(!hasDb)("refreshExpiringWatches", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (channelIds.length) await sql`delete from calendar_channels where channel_id in ${sql(channelIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("clears an expiring channel for a disconnected user and leaves far-future ones", async () => {
    const { sql } = await import("@/db");
    const { refreshExpiringWatches } = await import("@/lib/calendar-twoway");

    // Disconnected user (no Google token) with a channel expiring in 1h → within the
    // 48h window. refreshExpiringWatches drops it; registerWatch self-skips (no token).
    const expiringUser = randomUUID();
    profileIds.push(expiringUser);
    await sql`insert into profiles (id, email, name) values (${expiringUser}, ${`exp-${expiringUser}@test.dev`}, ${"Exp"})`;
    const expiringChannel = randomUUID();
    channelIds.push(expiringChannel);
    await sql`
      insert into calendar_channels (user_id, channel_id, resource_id, expiration)
      values (${expiringUser}, ${expiringChannel}, ${"res-exp"}, ${new Date(Date.now() + 60 * 60 * 1000)})
    `;

    // A different user whose channel is a week out → untouched.
    const liveUser = randomUUID();
    profileIds.push(liveUser);
    await sql`insert into profiles (id, email, name) values (${liveUser}, ${`live-${liveUser}@test.dev`}, ${"Live"})`;
    const liveChannel = randomUUID();
    channelIds.push(liveChannel);
    await sql`
      insert into calendar_channels (user_id, channel_id, resource_id, expiration)
      values (${liveUser}, ${liveChannel}, ${"res-live"}, ${new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)})
    `;

    const result = await refreshExpiringWatches("https://example.com/api/calendar/webhook");
    expect(result.skipped).toBeGreaterThanOrEqual(1); // disconnected user → skipped

    // Expiring channel was cleared; far-future channel untouched.
    expect(await sql`select id from calendar_channels where channel_id = ${expiringChannel}`).toHaveLength(0);
    expect(await sql`select id from calendar_channels where channel_id = ${liveChannel}`).toHaveLength(1);
  });
});
