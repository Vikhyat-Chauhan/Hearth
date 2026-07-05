import { describe, it, expect, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

const hasDb = !!process.env.DATABASE_URL;
const profileIds: string[] = [];
const channelIds: string[] = [];

describe.skipIf(!hasDb)("webhook channel-token verification", () => {
  afterAll(async () => {
    const { sql } = await import("@/db");
    if (channelIds.length) await sql`delete from calendar_channels where channel_id in ${sql(channelIds)}`;
    if (profileIds.length) await sql`delete from profiles where id in ${sql(profileIds)}`;
  });

  it("only resolves the owner when the channel token matches", async () => {
    const { sql } = await import("@/db");
    const { verifiedChannelOwner } = await import("@/lib/calendar-twoway");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`wt-${uid}@test.dev`}, ${"Watcher"})`;

    const channelId = randomUUID();
    channelIds.push(channelId);
    await sql`
      insert into calendar_channels (user_id, channel_id, token, resource_id)
      values (${uid}, ${channelId}, ${"secret-token"}, ${"res-1"})
    `;

    // Correct token → owner; wrong/absent token → null (forged notification).
    expect(await verifiedChannelOwner(channelId, "secret-token")).toBe(uid);
    expect(await verifiedChannelOwner(channelId, "wrong")).toBeNull();
    expect(await verifiedChannelOwner(channelId, null)).toBeNull();
    expect(await verifiedChannelOwner(randomUUID(), "secret-token")).toBeNull();
  });

  it("accepts a legacy channel that has no stored token", async () => {
    const { sql } = await import("@/db");
    const { verifiedChannelOwner } = await import("@/lib/calendar-twoway");

    const uid = randomUUID();
    profileIds.push(uid);
    await sql`insert into profiles (id, email, name) values (${uid}, ${`wt2-${uid}@test.dev`}, ${"Legacy"})`;

    const channelId = randomUUID();
    channelIds.push(channelId);
    // No token column value → legacy row registered before the token existed.
    await sql`insert into calendar_channels (user_id, channel_id, resource_id) values (${uid}, ${channelId}, ${"res-2"})`;

    expect(await verifiedChannelOwner(channelId, null)).toBe(uid);
  });
});
