// Shared types / data shapes for Hearth.
//
// FROZEN after Sprint 0: parallel feature streams read these but never edit them.
// Changes go through the user (Schema Change Protocol in docs/4-ORCHESTRATION.md).
//
// These are the source of truth for DB row shapes (see src/db/index.ts for the
// `sql` client) as well as API/UI contracts and enums shared across streams.
// Not every table has a named type here — call sites that only need an ad hoc
// subset of columns type their query inline with `sql<{...}[]>` instead.

export type Role = "admin" | "member";

export type CalendarProvider = "google";

export interface Household {
  id: string;
  name: string;
  adminUserId: string;
  inviteCode: string;
  createdAt: Date;
}

export interface Membership {
  id: string;
  householdId: string;
  userId: string;
  role: Role;
  joinedAt: Date;
}

export interface Chore {
  id: string;
  householdId: string;
  title: string;
  description: string | null;
  /** RFC 5545 RRULE string, e.g. "FREQ=WEEKLY;BYDAY=MO". Drives both the in-app schedule and the calendar event. */
  rrule: string;
  /** Effective schedule anchor (YYYY-MM-DD): the date the recurrence counts from. Moves to the edit date when the recurrence changes. Null on legacy rows → fall back to createdAt. */
  scheduleFrom: string | null;
  createdBy: string;
  active: boolean;
  createdAt: Date;
}

/** Maps a chore's calendar event for one assignee. Unique per (userId, choreId). */
export interface CalendarLink {
  id: string;
  userId: string;
  choreId: string;
  provider: CalendarProvider;
  externalEventId: string;
  lastSyncedAt: Date;
}

// --- P2 / later-SCOPE-phase shapes (additive). Money is integer cents. ---

/** SCOPE Phase 2 — a posted announcement. */
export interface Announcement {
  id: string;
  householdId: string;
  authorId: string;
  body: string;
  isAnonymous: boolean;
  createdAt: Date;
}

/** SCOPE Phase 3 — a tracked bill. amountCents is integer cents. */
export interface Bill {
  id: string;
  householdId: string;
  title: string;
  amountCents: number;
  /** Optional due date (YYYY-MM-DD), or null. */
  dueDate: string | null;
  paid: boolean;
  createdBy: string;
  createdAt: Date;
}

/** SCOPE Phase 5 — a shared expense paid by one member, split into shares. */
export interface Expense {
  id: string;
  householdId: string;
  description: string;
  amountCents: number;
  paidBy: string;
  createdBy: string;
  createdAt: Date;
}

/** Net balance for one member: positive = others owe them; negative = they owe. */
export interface MemberBalance {
  userId: string;
  name: string | null;
  email: string;
  netCents: number;
}
