import { createServerClient } from "@supabase/ssr";
import { getSupabaseAuthCookieOptions } from "@/utils/supabase/authCookies";
import { type NextRequest, NextResponse } from "next/server";

import type { Database } from "@/src/types/supabase";
import { getSupabasePublicEnv } from "@/utils/supabase/env";
import {
  isSuperadminProfile,
  SUPERADMIN_REQUIRED_ERROR_MESSAGE,
} from "@/utils/supabase/superadmin";

const isPublicRoute = (pathname: string) =>
  pathname === "/login" || isAuthCallback(pathname);

const isAuthCallback = (pathname: string) => pathname.startsWith("/auth/callback");

/**
 * Redirects while keeping any cookies the Supabase client wrote on `from` (for example clearing an expired
 * session), which a fresh redirect response would otherwise drop.
 */
const redirectWithCookies = (url: URL, from: NextResponse) => {
  const redirect = NextResponse.redirect(url);
  for (const cookie of from.cookies.getAll()) redirect.cookies.set(cookie);
  return redirect;
};

const redirectToLogin = (request: NextRequest, from: NextResponse, error?: string) => {
  const loginUrl = new URL("/login", request.url);

  if (error) {
    loginUrl.searchParams.set("error", error);
  }

  return redirectWithCookies(loginUrl, from);
};

export const updateSession = async (request: NextRequest) => {
  // The OAuth callback sets the new session itself. Checking the old session here could refresh a stale one,
  // fail, and add a cookie deletion to the same response that sets the new session, which signs the user
  // straight back out (they land on /login with no error and have to sign in twice).
  if (isAuthCallback(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  try {
    const { supabaseUrl, supabasePublicKey } = getSupabasePublicEnv();

    const supabase = createServerClient<Database>(supabaseUrl, supabasePublicKey, {
      cookieOptions: getSupabaseAuthCookieOptions(supabaseUrl),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }

          response = NextResponse.next({
            request,
          });

          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    });

    const pathname = request.nextUrl.pathname;
    const publicRoute = isPublicRoute(pathname);
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (publicRoute) {
      if (pathname !== "/login" || !user) {
        return response;
      }

      const isSuperadmin = await isSuperadminProfile(supabase, user.id);
      if (isSuperadmin) {
        return redirectWithCookies(new URL("/", request.url), response);
      }

      await supabase.auth.signOut({ scope: "local" });
      return redirectToLogin(request, response, SUPERADMIN_REQUIRED_ERROR_MESSAGE);
    }

    if (!user) {
      return redirectToLogin(request, response);
    }

    const isSuperadmin = await isSuperadminProfile(supabase, user.id);
    if (!isSuperadmin) {
      await supabase.auth.signOut({ scope: "local" });
      return redirectToLogin(request, response, SUPERADMIN_REQUIRED_ERROR_MESSAGE);
    }

    return response;
  } catch (error) {
    console.error("Auth proxy error:", error);

    if (isPublicRoute(request.nextUrl.pathname)) {
      return response;
    }

    return redirectToLogin(request, response, "Authentication check failed.");
  }
};
