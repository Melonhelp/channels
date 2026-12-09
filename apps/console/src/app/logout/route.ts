import { NextResponse, type NextRequest } from "next/server";
import { APP_PUBLIC_URL, SESSION_COOKIE } from "@/lib/auth-config";

/** Clears the session cookie (AUTH_MODE=password) and goes back to /login. */
export function GET(req: NextRequest) {
  const res = NextResponse.redirect(new URL("/login", APP_PUBLIC_URL || req.nextUrl.origin));
  res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
