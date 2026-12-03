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

type DealerGuardState =
  | "authorized"
  | "needs_signin"
  | "forbidden_role"
  | "validating";

/**
 * Pure synchronous access check, same shape as AdminRouteGuard's. The
 * dealer pages previously had NO guard at all: an unauthenticated visitor
 * could open /dealer-dashboard (rendered an empty shell) or
 * /dealer-settings (rendered a bare page plus a "No customer found.
 * Please log in." toast once the profile query 401'd). This gate bounces
 * a sessionless visitor to /auth/dealer-signin BEFORE any page paints.
 *
 * @param skipExpiryProbe — set when re-deciding after the validation
 *   refresh attempt, so a network-edge failure cannot loop validation.
 */
function computeDealerGuardState(skipExpiryProbe = false): DealerGuardState {
  // Step 1: Check authentication
  if (!isAuthenticated()) {
    return "needs_signin";
  }

  // Step 1b: provably-dead access token → validate before painting (same
  // flicker-kill as AdminRouteGuard; a live refresh token silently
  // recovers the session, an explicitly-rejected one goes to the dealer
  // sign-in — dealers → dealer signin, no mix up).
  if (!skipExpiryProbe && isAccessTokenPositivelyExpired()) {
    return "validating";
  }

  // Step 2: Drivers have their own app — a signed-in driver who opens a
  // dealer URL goes to their OWN dashboard (same homes the sign-in flow
  // uses). Customers (PRIVATE/BUSINESS) and admins pass: the backend
  // remains the real authorization authority on every dealer API call.
  if (getUser()?.roles?.includes("DRIVER")) {
    return "forbidden_role";
  }

  return "authorized";
}

/**
 * DealerRouteGuard wraps the customer-facing dealer pages.
 * It enforces:
 *   1. Authenticated → otherwise redirect to /auth/dealer-signin BEFORE
 *      the page paints (the page shell previously rendered for everyone —
 *      empty dashboard, stray "No customer found" toast).
 *   2. DRIVER role → redirect to the driver dashboard, never a dead end.
 *
 * Mirrors AdminRouteGuard exactly (component guard, sync localStorage
 * reads, shared revalidation for the one provably-expired case).
 */
export function DealerRouteGuard({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  // Sync first-render decision: authorized navigations never paint a
  // spinner frame between pages (house rule — see AdminRouteGuard).
  const [guardState, setGuardState] = useState<DealerGuardState>(
    computeDealerGuardState
  );

  // "validating": same contract as AdminRouteGuard — shared boot
  // revalidation behind the pending UI; only an explicitly-rejected
  // refresh credential (clearAuth ran) hard-redirects to the dealer
  // sign-in; a network error keeps the legacy query-layer behavior.
  useEffect(() => {
    if (guardState !== "validating") return;
    let active = true;
    void revalidateSession({
      force: true,
      reason: "dealer-route-guard",
    }).finally(() => {
      if (!active) return;
      if (!isAuthenticated()) {
        window.location.replace("/auth/dealer-signin?session=expired");
        return;
      }
      setGuardState(computeDealerGuardState(true));
    });
    return () => {
      active = false;
    };
  }, [guardState]);

  // Redirect states
  useEffect(() => {
    if (guardState === "needs_signin") {
      navigate({ to: "/auth/dealer-signin" });
    } else if (guardState === "forbidden_role") {
      navigate({ to: "/driver/dashboard" });
    }
  }, [guardState, navigate]);

  // Not authorized: spinner while redirecting / validating (house UX)
  if (guardState !== "authorized") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background-light dark:bg-background-dark">
        {guardState === "forbidden_role" ? (
          <>
            <ShieldAlert className="h-10 w-10 text-slate-400 mb-3" />
            <p className="text-sm text-slate-500 dark:text-slate-400">
              This area is for customers. Taking you back…
            </p>
          </>
        ) : (
          <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
        )}
      </div>
    );
  }

  // Authorized customer — render the page unchanged
  return <>{children}</>;
}
