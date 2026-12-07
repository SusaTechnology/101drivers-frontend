"use client";
import React, { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { isAuthenticated, getUser } from "@/lib/tanstack/dataQuery";
import { Loader2, ShieldAlert } from "lucide-react";

type GuardState = "loading" | "authenticated" | "needs_signin" | "not_admin";

/**
 * AdminRouteGuard wraps protected admin pages.
 * It enforces:
 *   1. Authenticated → otherwise redirect to /auth/admin-signin
 *   2. ADMIN role → otherwise show access denied
 *
 * Uses login response data (stored in localStorage) — no extra API calls,
 * mirroring how DriverRouteGuard gates driver pages.
 */
export function AdminRouteGuard({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const [guardState, setGuardState] = useState<GuardState>("loading");
  const [statusMessage, setStatusMessage] = useState("");

  useEffect(() => {
    checkAccess();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function checkAccess() {
    // Step 1: Check authentication
    if (!isAuthenticated()) {
      setGuardState("needs_signin");
      return;
    }

    const user = getUser();

    // Step 2: Check admin role
    if (!user?.roles?.includes("ADMIN")) {
      setStatusMessage("You don't have admin access.");
      setGuardState("not_admin");
      return;
    }

    // All checks passed
    setGuardState("authenticated");
  }

  // Redirect states
  useEffect(() => {
    if (guardState === "needs_signin") {
      navigate({ to: "/auth/admin-signin" });
    }
  }, [guardState, navigate]);

  // Loading spinner
  if (guardState === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background-light dark:bg-background-dark">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-sm text-slate-500 font-medium">Checking access...</p>
        </div>
      </div>
    );
  }

  // Non-admin — explicit denial screen
  if (guardState === "not_admin") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background-light dark:bg-background-dark p-6">
        <div className="max-w-md w-full text-center">
          <div className="w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mx-auto mb-6">
            <ShieldAlert className="w-8 h-8 text-red-600 dark:text-red-400" />
          </div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-white mb-3">
            Access Denied
          </h2>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            {statusMessage}
          </p>
          <button
            onClick={() => navigate({ to: "/" })}
            className="mt-8 inline-flex items-center gap-2 px-6 py-3 rounded-2xl text-sm font-bold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
          >
            Go Home
          </button>
        </div>
      </div>
    );
  }

  // Redirecting state — render nothing (useEffect handles the redirect)
  if (guardState === "needs_signin") {
    return null;
  }

  // Authenticated admin — render children
  return <>{children}</>;
}
