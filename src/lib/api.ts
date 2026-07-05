// Consistent JSON responses + uniform error handling for route handlers.
//
// Every protected/mutating route should wrap its logic in `withErrorHandling`
// so an unexpected throw becomes a structured 500 instead of leaking a stack.

import { NextResponse } from "next/server";

export function ok<T>(data: T, status = 200) {
  return NextResponse.json({ data }, { status });
}

export function badRequest(error: string, issues?: unknown) {
  return NextResponse.json({ error, issues }, { status: 400 });
}

export function unauthorized(error = "Not authenticated") {
  return NextResponse.json({ error }, { status: 401 });
}

export function forbidden(error = "Not allowed") {
  return NextResponse.json({ error }, { status: 403 });
}

export function notFound(error = "Not found") {
  return NextResponse.json({ error }, { status: 404 });
}

export function tooManyRequests(retryAfter: number, error = "Too many requests — try again shortly") {
  return NextResponse.json({ error }, { status: 429, headers: { "Retry-After": String(retryAfter) } });
}

export function serverError(error = "Something went wrong") {
  return NextResponse.json({ error }, { status: 500 });
}

/** Extract the last path segment (before any query string) as an `[id]` route param. */
export function idFromUrl(req: Request): string {
  return new URL(req.url).pathname.split("/").pop()!;
}

/** True if the request carries the correct `Authorization: Bearer <CRON_SECRET>` header. */
export function hasCronSecret(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

type Handler = (req: Request) => Promise<Response> | Response;

/**
 * Wrap a route handler so any thrown error becomes a 500 with a structured body.
 * Validation and auth should still be handled explicitly with badRequest/unauthorized.
 */
export function withErrorHandling(handler: Handler): Handler {
  return async (req: Request) => {
    try {
      return await handler(req);
    } catch (err) {
      console.error("[api] unhandled error:", err);
      return serverError();
    }
  };
}
