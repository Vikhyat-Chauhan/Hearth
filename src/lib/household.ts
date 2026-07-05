// Household domain helpers (server-only). Centralizes the "what household is
// this user in, and what role" lookup that every household-scoped feature needs.
//
// Multi-household (SCOPE Phase): a user may belong to several households. The
// "active" one is chosen by a cookie set via the household switcher; absent a
// valid cookie we fall back to their most recent membership.

import { randomBytes } from "node:crypto";
import type { NextResponse } from "next/server";
import { sql } from "@/db";
import { unsyncChore } from "@/lib/chore-sync";
import type { Role, Household, Membership } from "@/lib/types";

/** Cookie holding the user's currently-selected household id. */
export const ACTIVE_HOUSEHOLD_COOKIE = "hearth_active_household";

/** Make `householdId` the active household on `res`. */
export function setActiveHouseholdCookie(res: NextResponse, householdId: string) {
  res.cookies.set(ACTIVE_HOUSEHOLD_COOKIE, householdId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
}

/** Clear the active-household cookie on `res`. */
export function clearActiveHouseholdCookie(res: NextResponse) {
  res.cookies.set(ACTIVE_HOUSEHOLD_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

/**
 * Read the active-household cookie if we're in a request scope. Returns null
 * outside one (e.g. unit tests), so callers fall back to the most-recent rule.
 */
async function readActiveHouseholdCookie(): Promise<string | null> {
  try {
    // Imported lazily so non-request callers don't pull in the request API.
    const { cookies } = await import("next/headers");
    const store = await cookies();
    return store.get(ACTIVE_HOUSEHOLD_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

// Unambiguous alphabet (no 0/O/1/I) for human-shareable invite codes.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateInviteCode(length = 8): string {
  const bytes = randomBytes(length);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

export interface HouseholdContext {
  household: Household;
  membership: Membership;
  role: Role;
}

/**
 * The user's active household + role, or null if they belong to none. The
 * active household is the one named by the active-household cookie (when the
 * user is a member of it); otherwise their most recent membership.
 */
export async function getHouseholdContext(userId: string): Promise<HouseholdContext | null> {
  const rows = await sql<
    {
      householdId: string;
      householdName: string;
      adminUserId: string;
      inviteCode: string;
      householdCreatedAt: Date;
      membershipId: string;
      role: Role;
      joinedAt: Date;
    }[]
  >`
    select
      h.id as household_id,
      h.name as household_name,
      h.admin_user_id,
      h.invite_code,
      h.created_at as household_created_at,
      m.id as membership_id,
      m.role,
      m.joined_at
    from memberships m
    inner join households h on m.household_id = h.id
    where m.user_id = ${userId}
    order by m.joined_at desc
  `;
  if (rows.length === 0) return null;

  const activeId = await readActiveHouseholdCookie();
  const row = (activeId && rows.find((r) => r.householdId === activeId)) || rows[0];
  return {
    household: {
      id: row.householdId,
      name: row.householdName,
      adminUserId: row.adminUserId,
      inviteCode: row.inviteCode,
      createdAt: row.householdCreatedAt,
    },
    membership: {
      id: row.membershipId,
      householdId: row.householdId,
      userId,
      role: row.role,
      joinedAt: row.joinedAt,
    },
    role: row.role,
  };
}

/** Every household the user belongs to (with their role), most recent first. */
export async function listUserHouseholds(
  userId: string,
): Promise<{ id: string; name: string; role: Role }[]> {
  const rows = await sql<{ id: string; name: string; role: Role }[]>`
    select h.id, h.name, m.role
    from memberships m
    inner join households h on m.household_id = h.id
    where m.user_id = ${userId}
    order by m.joined_at desc
  `;
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role }));
}

/** The current user's display label (name, falling back to email). Used for
 * the "Posting as <you>" indicator on the board and shopping forms. */
export async function getProfileName(userId: string): Promise<string> {
  const [p] = await sql<{ name: string | null; email: string }[]>`
    select name, email from profiles where id = ${userId} limit 1
  `;
  return p?.name ?? p?.email ?? "you";
}

/** All members of a household, with their profile (name/email), admin first. */
export async function listMembers(householdId: string) {
  return sql<
    {
      userId: string;
      role: Role;
      joinedAt: Date;
      name: string | null;
      email: string;
      notifyAnnouncements: boolean;
      notifyChores: boolean;
    }[]
  >`
    select
      m.user_id,
      m.role,
      m.joined_at,
      p.name,
      p.email,
      p.notify_announcements,
      p.notify_chores
    from memberships m
    inner join profiles p on m.user_id = p.id
    where m.household_id = ${householdId}
    order by m.role desc
  `; // 'member' < 'admin' lexically; desc → admin first
}

/** Is this user the admin of this household? */
export async function isAdmin(userId: string, householdId: string): Promise<boolean> {
  const rows = await sql<{ role: Role }[]>`
    select role from memberships
    where user_id = ${userId} and household_id = ${householdId}
    limit 1
  `;
  return rows[0]?.role === "admin";
}

/**
 * Remove one user from a household: delete their calendar events + chore
 * assignments for this household's chores, then their membership. Shared by
 * the admin member-removal route and the leave / transfer-and-leave flows.
 * Chore completion logs are kept as history.
 */
export async function purgeMemberFromHousehold(userId: string, householdId: string): Promise<void> {
  const householdChores = await sql<{ id: string }[]>`
    select id from chores where household_id = ${householdId}
  `;
  const choreIds = householdChores.map((c) => c.id);

  for (const choreId of choreIds) {
    await unsyncChore(choreId, [userId]); // deletes their event + CalendarLink
  }
  if (choreIds.length) {
    await sql`
      delete from chore_assignments
      where chore_id in ${sql(choreIds)} and user_id = ${userId}
    `;
  }
  await sql`
    delete from memberships
    where household_id = ${householdId} and user_id = ${userId}
  `;
}

/** Is this user a member (any role) of this household? Authorizes shared features. */
export async function isMember(userId: string, householdId: string): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    select id from memberships
    where user_id = ${userId} and household_id = ${householdId}
    limit 1
  `;
  return rows.length > 0;
}

/** Which of these user ids are members of this household. Used to validate a
 * batch of chore assignees / expense participants in one query. */
export async function membersOf(householdId: string, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await sql<{ userId: string }[]>`
    select user_id from memberships
    where household_id = ${householdId} and user_id in ${sql(userIds)}
  `;
  return new Set(rows.map((r) => r.userId));
}
