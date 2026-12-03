"use client";
import React, { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  isAuthenticated,
  getUser,
  isAccessTokenPositivelyExpired,
  revalidateSession,
} from "@/lib/tanstack/dataQuery";
import { Loader2, ShieldAlert } from "lucide-react";

type AdminGuardState =
  | "authorized"
  | "needs_signin"
  | "forbidden"
  | "validating";

/**
 * Pure synchronous access check — same checks the guard always did, just
 * executed during the FIRST render instead of after it. Both inputs are
 * synchronous localStorage reads (isAuthenticated/getUser), so there is no
 * reason to paint a "checking" spinner frame between pages: that
 * after-mount state flip was the page-change flicker (old page unmounts →
 * full-screen spinner paints ≥1 frame → page appears). Authorized
 * navigations now swap straight to the page with no intermediate frame.
 *
 * @param skipExpiryProbe — set when re-validating after a refresh attempt
 *   (see the "validating" state): the probe must not re-arm itself or a
 *   network-edge refresh failure would loop validation forever.
 */
function computeAdminGuardState(skipExpiryProbe = false): AdminGuardState {
  // Step 1: Check authentication
  if (!isAuthenticated()) {
    return "needs_signin";
  }

  // Step 1b: Is the access token PROVABLY dead? localStorage holding a
  // token does not mean it still works — an expired JWT here used to pass
  // this guard, paint the whole admin dashboard, and only then get torn
  // down by the boot 401 → redirect (the "dashboard flickers, then kicks
  // me to the login" report). When the JWT itself says expired, resolve
  // behind the pending UI instead: revalidateSession reuses the shared
  // boot revalidation (one network call total) and a live refresh token
  // silently recovers the session — never a downgrade to a forced signin.
  if (!skipExpiryProbe && isAccessTokenPositivelyExpired()) {
    return "validating";
  }

  // Step 2: Check ADMIN role — authentication alone is NOT enough.
  const user = getUser();
  if (!user?.roles?.includes("ADMIN")) {
    return "forbidden";
  }

  return "authorized";
}

/**
 * AdminRouteGuard wraps protected admin pages.
 * It enforces:
 *   1. Authenticated → otherwise redirect to /auth/admin-signin
 *   2. ADMIN role → otherwise redirect the user to their OWN home
 *      (driver dashboard, dealer dashboard, or landing) — never leaves
 *      them on a dead end.
 *
 * The backend remains the real authorization authority (API calls carry
 * role guards); this guard only stops the UI from rendering admin pages
 * for non-admin accounts. Uses login response data stored in
 * localStorage — no extra API calls, no loading flash for a healthy
 * session. A PROVABLY-expired access token is the one async case
 * ("validating"): the shared session revalidation runs behind the pending
 * spinner, and only an explicitly-rejected refresh credential sends the
 * visitor to /auth/admin-signin.
 *
 * Mirrors DriverRouteGuard's house pattern (component guard, no router
 * beforeLoad), so admin pages behave exactly like driver pages today.
 */
export function AdminRouteGuard({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  // Resolved synchronously in the useState initializer — runs during the
  // first render, one per guard mount (= one per navigation), exactly the
  // cadence the old useEffect check ran at. Same states, same outcomes,
  // just without the guaranteed spinner paint in between.
  const [guardState, setGuardState] = useState<AdminGuardState>(
    computeAdminGuardState
  );

  // "validating": the stored access token is provably expired, so the page
  // must NOT paint (that paint-then-401 was the dashboard flicker). Run the
  // session revalidation — the SAME shared request the provider already
  // fires at app startup, so no extra network call — and re-decide:
  //   - refresh renewed the token        → authorized (silent recovery, no
  //                                        forced re-login — no downgrade)
  //   - refresh rejected 401 (clearAuth) → truly dead → role-correct signin
  //                                        with ?session=expired, hard
  //                                        redirect exactly like the
  //                                        provider's expired-session path
  //   - network error (session kept)     → legacy behavior: authorize and
  //                                        let the query layer own retries
  //                                        and the canonical redirect —
  //                                        never loop validation on a
  //                                        request that may succeed later
  useEffect(() => {
    if (guardState !== "validating") return;
    let active = true;
    void revalidateSession({ force: true, reason: "admin-route-guard" }).finally(
      () => {
        if (!active) return;
        if (!isAuthenticated()) {
          // refreshAccessToken() only clearAuth()s on an explicit 401 —
          // reaching here means the refresh credential itself was rejected.
          window.location.replace("/auth/admin-signin?session=expired");
          return;
        }
        setGuardState(computeAdminGuardState(true));
      }
    );
    return () => {
      active = false;
    };
  }, [guardState]);

  // Redirect states
  useEffect(() => {
    if (guardState === "needs_signin") {
      navigate({ to: "/auth/admin-signin" });
    } else if (guardState === "forbidden") {
      // Send the user to the dashboard that matches THEIR role — the same
      // homes the sign-in flow uses (DealerSignIn post-login navigation),
      // so a driver or customer who mistypes an admin URL just lands
      // where they belong.
      const roles = getUser()?.roles ?? [];
      if (roles.includes("DRIVER")) {
        navigate({ to: "/driver/dashboard" });
      } else if (
        roles.includes("BUSINESS_CUSTOMER") ||
        roles.includes("PRIVATE_CUSTOMER")
      ) {
        navigate({ to: "/dealer-dashboard" });
      } else {
        navigate({ to: "/" });
      }
    }
  }, [guardState, navigate]);

  // Unauthorized: spinner while redirecting (matches DriverRouteGuard UX)
  if (guardState !== "authorized") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background-light dark:bg-background-dark">
        {guardState === "forbidden" ? (
          <>
            <ShieldAlert className="h-10 w-10 text-slate-400 mb-3" />
            <p className="text-sm text-slate-500 dark:text-slate-400">
              You don't have admin access. Taking you back…
            </p>
          </>
        ) : (
          <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
        )}
      </div>
    );
  }

  // Authorized admin — render the page unchanged
  return <>{children}</>;
}
