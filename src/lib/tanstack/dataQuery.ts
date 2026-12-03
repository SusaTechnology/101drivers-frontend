"use client";
import { useRef } from "react";
import {
  keepPreviousData,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryKey, UseMutationResult } from "@tanstack/react-query";
import { socketConnect, socketDisconnect } from "@/lib/socket";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { safeLocalStorage } from "@/lib/safeStorage";
import { uploadTracker } from "@/lib/uploadFeedback";

// ==================== TOKEN & USER MANAGEMENT ====================
const ACCESS_TOKEN_KEY = "accessToken";
const USER_KEY = "currentUser";
// The refresh token from the login/refresh response body. The PRIMARY refresh
// credential is still the httpOnly cookie, but Safari/iOS standalone PWAs (and
// Chrome with third-party cookies disabled) never store or send cross-site
// cookies — from the app origin the API cookie is third-party. Without a
// fallback, those users were force-logged-out every ~15 minutes when the
// access token expired. We persist the body refresh token and send it in the
// `x-refresh-token` header; the backend accepts either credential.
const REFRESH_TOKEN_KEY = "refreshToken";

let currentAccessToken: string | null = null;
let refreshTokenPromise: Promise<string> | null = null;
let lastRefreshAttemptTime: number = 0;
const REFRESH_COOLDOWN_MS = 5000; // 5 seconds cooldown between refresh NETWORK attempts
// Outcome of the last completed refresh attempt. The cooldown must not turn a
// healthy session into an error: when the previous refresh SUCCEEDED, callers
// that raced a 401 against it should receive the (already fresh) token rather
// than a thrown "on cooldown" error. See refreshShared().
let lastRefreshSucceeded: boolean = false;

// User data (id, username, roles) from login response
let currentUser: {
  id: string;
  username: string;
  email?: string | null;
  fullName?: string | null;
  profileId: string | null;
  roles: string[];
  email?: string | null;
  // Approval status for customers and drivers
  customerApprovalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  driverStatus?: 'WAITLISTED' | 'INVITED' | 'PENDING' | 'PENDING_APPROVAL' | 'MEETING_REQUESTED' | 'APPROVED' | 'SUSPENDED' | 'REJECTED' | 'ON_HOLD';
  // Onboarding status for drivers
  onboardingCompleted?: boolean;
  onboardingToken?: string | null;
  // User active status
  isActive?: boolean;
  // Elevated-admin flag (ADMIN rows only). Sent fresh from the login /
  // refresh response; gates the super-admin actions on the Users page.
  // The server re-verifies on every request — this only drives the UI.
  isSuperAdmin?: boolean;
  // Better Auth session marker (drivers signed in via Google/Microsoft/
  // Apple/Yahoo). Routed to the ba-session bridge instead of the legacy
  // JWT refresh flow. See src/lib/betterAuth/ba-session.ts.
  authSystem?: 'better-auth';
} | null = null;

export function getAccessToken(): string | null {
  return currentAccessToken ?? safeLocalStorage.get(ACCESS_TOKEN_KEY);
}

export function setAccessToken(token: string) {
  currentAccessToken = token;
  if (token) safeLocalStorage.set(ACCESS_TOKEN_KEY, token);
  else safeLocalStorage.remove(ACCESS_TOKEN_KEY);
  // Connect WebSocket when user logs in
  socketConnect(token);
}

export function getRefreshToken(): string | null {
  return safeLocalStorage.get(REFRESH_TOKEN_KEY);
}

/** Persists the refresh token (null clears it). */
export function setRefreshToken(token: string | null | undefined) {
  if (token) safeLocalStorage.set(REFRESH_TOKEN_KEY, token);
  else safeLocalStorage.remove(REFRESH_TOKEN_KEY);
}

export function getUser() {
  if (!currentUser) {
    const stored = safeLocalStorage.get(USER_KEY);
    if (stored) currentUser = JSON.parse(stored);
  }
  return currentUser;
}

export function setUser(user: typeof currentUser) {
  currentUser = user;
  if (user) safeLocalStorage.set(USER_KEY, JSON.stringify(user));
  else safeLocalStorage.remove(USER_KEY);
}

// Remember the last known roles so the session-expired redirect
// can send the user to the correct role-specific login page even after clearAuth().
let lastKnownRoles: string[] = [];

export function clearAuth() {
  // Snapshot roles before wiping — provider.tsx needs them for redirect
  if (currentUser?.roles) {
    lastKnownRoles = [...currentUser.roles];
  }
  currentAccessToken = null;
  currentUser = null;
  refreshTokenPromise = null;
  // NOTE: lastRefreshAttemptTime is deliberately NOT reset here. It rate-limits
  // refresh NETWORK calls; resetting it (as this used to do) would let every
  // pending query fire its own refresh right after a failed refresh /
  // logout, hammering the endpoint exactly when the session is dead.
  lastRefreshSucceeded = false;
  safeLocalStorage.remove(ACCESS_TOKEN_KEY);
  safeLocalStorage.remove(USER_KEY);
  safeLocalStorage.remove(REFRESH_TOKEN_KEY);
  // Disconnect WebSocket when user logs out
  socketDisconnect();
}

/** Returns the last known roles even after clearAuth() wiped the user. */
export function getLastKnownRoles(): string[] {
  return lastKnownRoles;
}

// Check if user is currently authenticated
export function isAuthenticated(): boolean {
  return !!(getAccessToken() && getUser());
}

/**
 * Expiry of the access token as CLAIMED BY THE TOKEN ITSELF — a pure
 * client-side base64url decode of the JWT payload, no network. Returns
 * epoch-ms, or null when the token carries no decodable exp claim
 * (Better Auth sessions carry the "better-auth" SENTINEL token, and
 * opaque tokens simply have no payload to read — those are owned by the
 * bridge / the regular 401 path, never by this probe).
 *
 * Route guards use this to distinguish "localStorage still holds a token"
 * from "that token is provably dead" — the second case is what painted
 * a dashboard for one frame before the boot 401 tore it down (the flicker).
 */
export function getAccessTokenExpiry(): number | null {
  const token = getAccessToken();
  if (!token) return null;
  try {
    const payloadPart = token.split(".")[1];
    if (!payloadPart) return null;
    const base64 = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** True only when the token is a decodable JWT AND its exp is in the past. */
export function isAccessTokenPositivelyExpired(): boolean {
  const expiry = getAccessTokenExpiry();
  return expiry !== null && expiry < Date.now();
}

// ==================== BETTER AUTH BRIDGE (drivers) ====================
// Registered by src/lib/betterAuth/ba-session.ts on module load. Nullable by
// design: with no bridge (or a non-Better-Auth session) every path below
// behaves exactly as before — zero behavior change for legacy JWT users.
//   isSession()    → is the current cache a Better Auth session?
//   refresh()      → re-sync the Better Auth session into the cache (and
//                    return the sentinel access token) instead of calling
//                    the legacy /auth/refresh-token endpoint, which would
//                    401 and tear the session down.
//   sessionToken() → the in-memory session token for the Authorization
//                    header on browsers that block the session cookie.
interface BetterAuthBridge {
  isSession: () => boolean;
  refresh: () => Promise<string>;
  sessionToken: () => string | null;
}

let betterAuthBridge: BetterAuthBridge | null = null;

export function registerBetterAuthBridge(bridge: BetterAuthBridge): void {
  betterAuthBridge = bridge;
}

// ==================== PROACTIVE TOKEN REFRESH ====================
// Refresh token every 10 minutes to keep session alive (like WhatsApp)
const TOKEN_REFRESH_INTERVAL = 10 * 60 * 1000; // 10 minutes
let refreshIntervalId: ReturnType<typeof setInterval> | null = null;

export function startSessionKeepAlive() {
  // Don't start if already running
  if (refreshIntervalId) return;
  
  // Only start if user is authenticated
  if (!isAuthenticated()) return;
  
  console.log('🔄 Starting session keep-alive...');
  
  refreshIntervalId = setInterval(async () => {
    // Check if still authenticated before refreshing
    if (!isAuthenticated()) {
      stopSessionKeepAlive();
      return;
    }
    
    try {
      console.log('🔄 Proactive token refresh...');
      await refreshShared();
    } catch (error) {
      console.error('Proactive refresh failed:', error);
      // Don't clear auth on proactive refresh failure
      // The next API call will handle it if needed
    }
  }, TOKEN_REFRESH_INTERVAL);
}

export function stopSessionKeepAlive() {
  if (refreshIntervalId) {
    console.log('🛑 Stopping session keep-alive');
    clearInterval(refreshIntervalId);
    refreshIntervalId = null;
  }
}

// Initialize session keep-alive on page load if authenticated
if (typeof window !== 'undefined') {
  // Check on load
  if (isAuthenticated()) {
    startSessionKeepAlive();
    // Connect WebSocket on page load if already authenticated
    socketConnect(getAccessToken());
  }
  
  // Also refresh token when tab becomes visible (user returns to app)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isAuthenticated()) {
      // Silently refresh token when user comes back to the tab.
      // Goes through the shared helper so it deduplicates with any
      // in-flight reactive refresh instead of racing it.
      refreshShared().catch(() => {
        // Ignore errors - user might need to re-login on next action
      });
    }
  });
}

// ==================== TYPES ====================

export interface QueryParams<T> {
  apiEndPoint: string;
  columnFilters?: Record<string, any>;
  globalFilter?: string;
  sorting?: { id: string; desc: boolean }[];
  pagination?: { pageIndex: number; pageSize: number };
  refetchInterval?: number | false;
  enabled?: boolean;
  noFilter?: boolean;
  fetchWithoutRefresh?: boolean;
  /** If true, skip token refresh on 401. Use for public endpoints. */
  publicEndpoint?: boolean;
  queryKey?: QueryKey;
  select?: (data: any) => T;
  staleTime?: number;
}

export interface MutationParams<TData = any, TVariables = any> {
  apiEndPoint: string;
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  onSuccessInvalidate?: boolean;
  onSuccess?: (data: TData, variables: TVariables) => void;
  onError?: (error: unknown) => void;
  onSettled?: () => void;
  getBody?: (variables: TVariables) => BodyInit | null | undefined;
  invalidateQueryKey?: QueryKey[];
  fetchWithoutRefresh?: boolean;
  /** If true, skip all auth logic including token refresh on 401. Use for public endpoints like login. */
  publicEndpoint?: boolean;
  /**
   * Per-request headers, merged over the defaults. Use sparingly: any
   * custom header forces a CORS preflight, and the API must allow it.
   * The only current consumer is the driver signup device-gate signal
   * (x-device-touch) on POST /auth/signup/driver.
   */
  headers?: HeadersInit;
  successMessage?: string;
  errorMessage?: string;
}

// ==================== BASE FETCH ====================

/**
 * Run a single deduplicated token refresh.
 *
 * All refresh call sites (ensureAuth, 401 retry in baseFetch, file uploads,
 * authFetchRaw, keep-alive interval) go through this helper so that concurrent
 * callers share one in-flight request. The shared promise is ALWAYS cleared in
 * `finally` — previously a failed refresh left a rejected promise in
 * `refreshTokenPromise`, which poisoned every later caller with the stale
 * error even after the cooldown had passed.
 */
async function refreshShared(): Promise<string> {
  try {
    if (!refreshTokenPromise) {
      refreshTokenPromise = refreshAccessToken().then(
        (token) => {
          lastRefreshSucceeded = true;
          return token;
        },
        (error) => {
          lastRefreshSucceeded = false;
          throw error;
        },
      );
    }
    return await refreshTokenPromise;
  } finally {
    refreshTokenPromise = null;
  }
}

async function ensureAuth(): Promise<string | null> {
  let token = getAccessToken();
  const user = getUser();

  if (!token || !user) {
    token = await refreshShared();
  }

  return token;
}

async function baseFetch<T>(
  url: string,
  options: RequestInit,
  requiresAuth = true,
  skipTokenRefresh = false,
): Promise<T> {
  // Never force a JSON content-type on multipart bodies — the browser must
  // set `multipart/form-data; boundary=...` itself or the server cannot parse
  // the request (this is what previously forced uploads into useFileUpload).
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers: HeadersInit = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    // NO global x-device-touch here. The header is a signup device-gate
    // signal, and the backend gate reads it ONLY on POST /auth/signup/
    // driver — attaching it to every request made desktop browsers fail
    // CORS preflight on every API call until the API allowlisted it.
    // Call sites that need it pass `headers` explicitly (the driver
    // signup mutations do); per-request headers land here via
    // ...options.headers.
    ...options.headers,
  };

  // Add authorization if required
  if (requiresAuth) {
    const token = await ensureAuth();
    if (token) {
      // Better Auth sessions carry the REAL session token in memory (the
      // ba-session bridge) — prefer it over the sentinel so requests still
      // authenticate on browsers that block the session cookie.
      const effectiveToken =
        betterAuthBridge?.isSession()
          ? betterAuthBridge.sessionToken() ?? token
          : token;
      if (Array.isArray(headers)) {
        headers.push(["Authorization", `Bearer ${effectiveToken}`]);
      } else if (headers instanceof Headers) {
        headers.set("Authorization", `Bearer ${effectiveToken}`);
      } else {
        // @ts-ignore
        headers.Authorization = `Bearer ${effectiveToken}`;
      }
    }
  }

  const finalOptions: RequestInit = {
    ...options,
    headers,
    // Include cookies for auth endpoints (login, refresh-token, logout)
    // These endpoints need to set/read the httpOnly refresh token cookie.
    // Better Auth sessions include cookies on EVERY call — the hybrid guard
    // reads the HTTP-only session cookie on all protected endpoints.
    credentials:
      url.includes('/auth/') || betterAuthBridge?.isSession()
        ? "include"
        : "omit" as RequestCredentials,
  };

  try {
    // JSON calls get a hard 30s deadline (fetchWithTimeout) so a half-open
    // connection — iOS suspension, Wi-Fi↔cellular flap — can never wedge a
    // query until the OS TCP stack gives up minutes later. Multipart uploads
    // stay deadline-free: slow mobile uplinks are normal and the upload
    // overlay owns their failure UX.
    const response = isFormData
      ? await fetch(url, finalOptions)
      : await fetchWithTimeout(url, finalOptions);

    // Handle 401 with token refresh ONLY if not a public endpoint.
    // 401 = token expired/invalid → a fresh token can fix it.
    // 403 = authenticated but NOT ALLOWED (role/permission) — refreshing the
    // token cannot change that, and if the refresh cookie happens to be
    // missing/expired the 401 from the refresh endpoint would incorrectly log
    // the user out with "Session expired" instead of surfacing the real
    // permission error. So 403 is surfaced directly, never retried.
    if (response.status === 401 && !skipTokenRefresh) {
      const newToken = await refreshShared();

      // Retry with new token — for Better Auth sessions the bridge refresh
      // re-captures the in-memory session token; use it over the sentinel.
      const retryToken =
        betterAuthBridge?.isSession()
          ? betterAuthBridge.sessionToken() ?? newToken
          : newToken;
      //@ts-ignore
      headers.Authorization = `Bearer ${retryToken}`;
      const retryResponse = isFormData
        ? await fetch(url, { ...finalOptions, headers })
        : await fetchWithTimeout(url, { ...finalOptions, headers });

      if (!retryResponse.ok) {
        throw await parseError(retryResponse);
      }

      // Handle 204 No Content
      if (retryResponse.status === 204) {
        return null as T;
      }

      return retryResponse.json();
    }

    if (!response.ok) {
      throw await parseError(response);
    }

    // Handle 204 No Content
    if (response.status === 204) {
      return null as T;
    }

    return response.json();
  } catch (error) {
    // Re-throw any errors (network errors, parse errors, etc.)
    throw error;
  }
}

// ==================== REFRESH TOKEN ====================
// Refresh token function – will be implemented when backend provides refresh token
async function refreshAccessToken(): Promise<string> {
  // Better Auth sessions (drivers): re-sync via the bridge instead of the
  // legacy refresh-token endpoint (no legacy refresh cookie exists for
  // these users — calling it would 401 and tear the session down).
  if (betterAuthBridge?.isSession()) {
    return betterAuthBridge.refresh();
  }
  // Rate-limit refresh NETWORK calls. A refresh attempt ran recently if we're
  // inside the cooldown window — but that is only a reason to fail the caller
  // when the last attempt FAILED (dead refresh credential: don't hammer the
  // endpoint with an infinite 401→refresh loop). When the last attempt
  // SUCCEEDED, the access token in memory is already fresh, so callers that
  // raced a 401 against that refresh simply receive the current token and
  // retry their request. Previously this branch threw unconditionally, which
  // produced bursts of random "failed to load" errors: every request that had
  // left the browser with the old token got a hard error even though the
  // session was perfectly valid.
  const now = Date.now();
  if (now - lastRefreshAttemptTime < REFRESH_COOLDOWN_MS) {
    if (lastRefreshSucceeded) {
      const freshToken = getAccessToken();
      if (freshToken) {
        console.log('♻️ Refresh recently succeeded — reusing fresh token');
        return freshToken;
      }
    }
    // DEAD-SESSION CONVERGENCE: when a refresh was rejected with 401,
    // clearAuth() already tore the session down. Every OTHER query that
    // raced the failure lands HERE, inside the cooldown window. Throwing
    // the old cryptic "on cooldown" error made each of them retry 3× and
    // paint redundant error toasts, while the one redirect that should
    // have fired never did (its message didn't contain 'Session expired').
    // Throwing the canonical session error makes every racing query
    // converge on the same cache onError → exactly ONE redirect to the
    // role's login page, immediately (provider skips retries for it).
    if (!getAccessToken() && !getUser()) {
      throw new Error("Session expired. Please login again.");
    }
    console.log('⏳ Refresh on cooldown, waiting...');
    throw new Error('Token refresh on cooldown - please wait');
  }
  
  lastRefreshAttemptTime = now;
  console.log('🔄 Refreshing token...');
  
  try {
    const storedRefreshToken = getRefreshToken();
    // Deadline applies here too: a hung refresh wedges ensureAuth(), and
    // every query behind it, forever. A timeout rejects like any refresh
    // failure — auth is NOT cleared (network errors never log users out).
    const response = await fetchWithTimeout(
      `${import.meta.env.VITE_API_URL}/api/auth/refresh-token`,
      {
        method: "GET", // adjust to POST if needed
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          // Fallback credential for browsers that block the cross-site
          // httpOnly cookie (iOS PWA standalone mode, Safari ITP, Chrome
          // with third-party cookies disabled). The backend accepts the
          // cookie OR this header — whichever the browser is able to send.
          ...(storedRefreshToken
            ? { "x-refresh-token": storedRefreshToken }
            : {}),
        },
      }
    );

    if (!response.ok) {
      // Only clear auth if refresh token is explicitly rejected (401)
      // Other errors (500, network issues) should NOT clear auth
      if (response.status === 401) {
        console.error('Refresh token rejected - session truly expired');
        clearAuth();
        throw new Error("Session expired. Please login again.");
      }
      // For other errors, throw without clearing auth - it might be temporary
      throw new Error(`Token refresh failed with status ${response.status}`);
    }

    const data = await response.json();
    const newAccessToken = data.accessToken;
    setAccessToken(newAccessToken);

    // The backend rotates the refresh token on every refresh. Persist the
    // new one so the header fallback (and thus sessions on third-party-
    // cookie-blocked browsers) keeps working with a sliding expiry window.
    if (data.refreshToken) setRefreshToken(data.refreshToken);

    // If the refresh response includes user data, refresh the stored user so
    // role/approval-status changes made server-side propagate into the UI.
    // NOTE: profileId is null for admins (resolveAuthMeta only resolves a
    // profile for customers/drivers), so it must NOT be required here —
    // the old strict `data.profileId` check silently skipped the user
    // refresh for every admin session. The merge itself is centralized in
    // mergeSessionUser (explicit omitted-vs-null-vs-false semantics — the
    // single owner of session-merge rules for refresh AND /auth/session).
    if (data.id && data.username && data.roles) {
      setUser(mergeSessionUser(getUser(), data));
    }

    return newAccessToken;
  } catch (error) {
    // Don't clear auth on network errors or temporary failures
    // Only re-throw the error - the calling code will handle it
    console.error('Token refresh error:', error);
    throw error;
  }
  
}

// ==================== SESSION STATE SYNC ====================
//
// One owner for "how a server session snapshot lands in the client cache".
// The cache exists ONLY for fast initial rendering (no flicker, no
// per-navigation spinners) — it is never authorization; every operational
// API re-verifies driver status server-side (DriverApprovedGuard et al.).

/** The user fields a session payload may carry (login / refresh / session). */
const SESSION_USER_FIELDS = [
  "id",
  "profileId",
  "username",
  "email",
  "fullName",
  "roles",
  "customerApprovalStatus",
  "driverStatus",
  "onboardingCompleted",
  "onboardingToken",
  "isActive",
  "isSuperAdmin",
] as const;

type SessionUser = NonNullable<typeof currentUser>;

/**
 * Merge a server session snapshot into the cached user with EXPLICIT
 * semantics per property:
 *   - omitted from the response  → PRESERVE the cached value (an older
 *     backend that predates a field must not erase what login stored —
 *     that wipe is what once bounced approved drivers into onboarding),
 *   - explicitly `null`          → take the null (the server says the
 *     relation is gone; null is a fact, not an omission),
 *   - explicitly `false`         → take the false (never treated as
 *     missing — `??` cannot distinguish these, hence `key in response`),
 *   - a new valid value          → take it (fresh server truth wins).
 * A response for a DIFFERENT user id replaces the cache wholesale (account
 * switch), and an empty cache trusts the server outright.
 */
export function mergeSessionUser(
  prev: typeof currentUser,
  incoming: Record<string, unknown> | null | undefined
): SessionUser {
  if (!incoming) return prev as SessionUser;
  if (!prev) return incoming as SessionUser;
  if (
    typeof incoming.id === "string" &&
    incoming.id &&
    incoming.id !== prev.id
  ) {
    return incoming as SessionUser;
  }

  const merged: Record<string, unknown> = { ...prev };
  for (const key of SESSION_USER_FIELDS) {
    if (key in incoming) {
      merged[key] = incoming[key];
    }
  }
  return merged as SessionUser;
}

/** Fired after revalidateSession lands authoritative state in the cache. */
type SessionListener = (user: SessionUser) => void;
const sessionListeners = new Set<SessionListener>();

/** Subscribe to cache updates from session revalidation (returns unsubscriber). */
export function onSessionUpdated(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

// Freshness policy: a revalidated session is trusted for 30s (mirrors the
// driver layout's previous 30s revalidation window). Tab-foreground and
// mount triggers inside the window are no-ops, so quick tab switches stay
// free of request storms while real absences still re-sync.
const SESSION_REVALIDATE_FRESH_MS = 30_000;
let lastSessionRevalidatedAt = 0;
let sessionRevalidateSeq = 0;
let sessionRevalidateInFlight: Promise<SessionUser> | null = null;

/**
 * Re-fetch the authoritative session (GET /auth/session) and merge it into
 * the cache. Failure-safe by design:
 *   - network/timeout/5xx → keep the cached session, never log out, never
 *     redirect (correctness is enforced server-side per request anyway);
 *   - 401/403 → one silent refresh retry, then keep the cache too (the
 *     normal query-level "Session expired" path owns hard expiry UX);
 *   - concurrent calls are deduplicated into one request;
 *   - a superseded response can never overwrite newer state (sequence
 *     guard) — no stale-response race.
 */
export async function revalidateSession(opts?: {
  force?: boolean;
  reason?: string;
}): Promise<SessionUser> {
  const cached = getUser();
  if (!isAuthenticated()) return cached as SessionUser;

  const reason = opts?.reason ?? "unspecified";
  if (
    !opts?.force &&
    cached &&
    Date.now() - lastSessionRevalidatedAt < SESSION_REVALIDATE_FRESH_MS
  ) {
    return cached as SessionUser;
  }
  if (sessionRevalidateInFlight) {
    return sessionRevalidateInFlight;
  }

  const seq = ++sessionRevalidateSeq;
  const request = (async (): Promise<SessionUser> => {
    // Better Auth (social) sessions carry a sentinel access token ("better-
    // auth") — the legacy /auth/session endpoint validates real JWTs only,
    // so fetching it here would 401 on every call. The registered bridge
    // refresh is the authoritative sync path for those sessions: it re-
    // validates the cookie/bearer session and lands fresh driver context
    // (roles/driverStatus/onboarding) into the SAME cache. Failures keep
    // the cached session — a dead bridge session throws the canonical
    // "Session expired" after clearAuth, which the regular expiry path owns.
    if (betterAuthBridge?.isSession()) {
      try {
        await betterAuthBridge.refresh();
        if (seq !== sessionRevalidateSeq) {
          return getUser() as SessionUser;
        }
        lastSessionRevalidatedAt = Date.now();
        const merged = getUser() as SessionUser;
        for (const listener of sessionListeners) {
          try {
            listener(merged);
          } catch {
            // A broken listener must never break the revalidation.
          }
        }
        return merged;
      } catch {
        console.warn(
          `session revalidate (${reason}): better-auth refresh failed — keeping cached session`
        );
        return getUser() as SessionUser;
      }
    }

    const attempt = (): Promise<Response> =>
      fetchWithTimeout(`${import.meta.env.VITE_API_URL}/api/auth/session`, {
        method: "GET",
        credentials: "include",
        headers: { Authorization: `Bearer ${getAccessToken() ?? ""}` },
      });

    try {
      let response = await attempt();
      if ((response.status === 401 || response.status === 403) && getRefreshToken()) {
        try {
          await refreshShared();
        } catch {
          // Refresh failure keeps the cached session; hard expiry is owned
          // by the regular query path — this function must not fight it.
        }
        response = await attempt();
      }

      if (!response.ok) {
        console.warn(
          `session revalidate (${reason}): HTTP ${response.status} — keeping cached session`
        );
        return getUser() as SessionUser;
      }

      const fresh = await response.json();
      // Out-of-order guard: a newer revalidation superseded this one.
      if (seq !== sessionRevalidateSeq) {
        return getUser() as SessionUser;
      }

      const merged = mergeSessionUser(getUser(), fresh);
      setUser(merged);
      lastSessionRevalidatedAt = Date.now();
      for (const listener of sessionListeners) {
        try {
          listener(merged);
        } catch {
          // A broken listener must never break the revalidation.
        }
      }
      return merged;
    } catch (error) {
      console.warn(
        `session revalidate (${reason}) failed — keeping cached session:`,
        error instanceof Error ? error.message : error
      );
      return getUser() as SessionUser;
    }
  })();

  sessionRevalidateInFlight = request;
  try {
    return await request;
  } finally {
    if (sessionRevalidateInFlight === request) {
      sessionRevalidateInFlight = null;
    }
  }
}

// Foreground revalidation: when the tab comes back, re-sync if the cache
// went stale while hidden. Registered once at module load; the freshness
// gate makes quick tab switches free.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void revalidateSession({ reason: "tab-foreground" });
    }
  });
}

// ==================== ERROR PARSING ====================

/**
 * Parsed error from a failed API response.
 *
 * Backend endpoints that throw NestJS `BadRequestException({ code, message,
 * details })` (e.g. `PricingEditException`) will produce a response body
 * like:
 *   {
 *     statusCode: 400,
 *     error: "Bad Request",
 *     code: "NO_SAVED_CARD",
 *     message: "You don't have a saved card...",
 *     details: { ... }
 *   }
 *
 * We preserve `code` and `details` on the thrown Error so callers (e.g. the
 * PricingEditErrorDialog) can switch on `err.code` to show the right
 * recovery button. Callers that only read `.message` are unaffected.
 */
export interface ParsedApiError extends Error {
  code?: string;
  details?: Record<string, unknown>;
  status?: number;
}

async function parseError(response: Response): Promise<ParsedApiError> {
  let errorData: any;
  try {
    errorData = await response.json();
  } catch {
    const e = new Error(`Request failed with status ${response.status}`) as ParsedApiError;
    e.status = response.status;
    return e;
  }

  // Build the base error from the message field.
  let msg: string;
  if (errorData?.message) {
    msg = Array.isArray(errorData.message)
      ? errorData.message.join("; ")
      : String(errorData.message);
  } else if (errorData?.errors) {
    msg = Object.values(errorData.errors).flat().join(", ");
  } else {
    msg = `Request failed with status ${response.status}`;
  }

  const err = new Error(msg) as ParsedApiError;

  // Preserve structured fields from NestJS exception objects.
  // BadRequestException({ code, message, details }) puts `code` and
  // `details` at the top level of the response body (alongside `statusCode`
  // and `error`). Capture them so frontend dialogs can switch on `err.code`.
  if (errorData && typeof errorData.code === "string") {
    err.code = errorData.code;
  }
  if (errorData && errorData.details && typeof errorData.details === "object") {
    err.details = errorData.details;
  }
  err.status = response.status;

  return err;
}

// ==================== QUERY HOOK ====================

export function useDataQuery<T = any>({
  apiEndPoint,
  refetchInterval,
  columnFilters = {},
  globalFilter = "",
  sorting = [],
  pagination = { pageIndex: 0, pageSize: 10 },
  enabled = true,
  noFilter = false,
  fetchWithoutRefresh = false,
  publicEndpoint = false,
  queryKey: passedQueryKey,
  select,
  staleTime = 5 * 60 * 1000, // 5 minutes default
}: QueryParams<T>) {
  const requiresAuth = !fetchWithoutRefresh;
  const skipTokenRefresh = publicEndpoint;

  const baseKey: QueryKey = passedQueryKey || ["data", apiEndPoint];

  // Build query key with dependencies
  const queryKey: QueryKey = [
    ...(Array.isArray(baseKey) ? baseKey : [baseKey]),
    {
      globalFilter,
      noFilter,
      pageIndex: pagination.pageIndex,
      pageSize: pagination.pageSize,
      columnFilters,
      sorting,
    },
  ];

  return useQuery<T>({
    queryKey,
    queryFn: async () => {
      const url = new URL(apiEndPoint, window.location.origin);

      // Add query params for filtered endpoints
      if (!noFilter) {
        url.searchParams.set("page", String(pagination.pageIndex + 1));
        url.searchParams.set("limit", String(pagination.pageSize));

        if (globalFilter) {
          url.searchParams.set("search", globalFilter);
        }

        if (Object.keys(columnFilters).length > 0) {
          Object.entries(columnFilters).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== "") {
              url.searchParams.set(key, String(value));
            }
          });
        }

        if (sorting.length > 0) {
          const sortParam = sorting
            .map((sort) => `${sort.id}:${sort.desc ? "desc" : "asc"}`)
            .join(",");
          url.searchParams.set("sort", sortParam);
        }
      }

      return baseFetch<T>(
        url.toString(),
        {
          method: "GET",
        },
        requiresAuth,
        skipTokenRefresh,
      );
    },
    placeholderData: keepPreviousData,
    refetchInterval,
    enabled,
    select,
    staleTime,
    gcTime: 10 * 60 * 1000, // 10 minutes cache time
  });
}

// ==================== MUTATION HOOK ====================

export function useDataMutation<TData = any, TVariables = any>({
  apiEndPoint,
  method = "POST",
  onSuccessInvalidate = true,
  onSuccess,
  onError,
  onSettled,
  getBody = (variables) => JSON.stringify(variables),
  invalidateQueryKey,
  fetchWithoutRefresh = false,
  publicEndpoint = false,
  headers,
  successMessage,
  errorMessage,
}: MutationParams<TData, TVariables>) {
  const queryClient = useQueryClient();
  const requiresAuth = !fetchWithoutRefresh;
  const skipTokenRefresh = publicEndpoint;

  return useMutation<
    TData,
    Error,
    TVariables & { pathParams?: Record<string, string | number> }
  >({
    mutationFn: async (variables) => {
      const { pathParams, ...cleanVariables } = variables || {};

      // Replace path parameters in endpoint
      let finalEndpoint = apiEndPoint;
      if (pathParams) {
        Object.entries(pathParams).forEach(([key, value]) => {
          finalEndpoint = finalEndpoint.replace(
            `:${key}`,
            encodeURIComponent(String(value)),
          );
        });
      }

      const body =
        method === "DELETE" && !getBody
          ? undefined
          : getBody(cleanVariables as TVariables);

      return baseFetch<TData>(
        finalEndpoint,
        {
          method,
          body,
          headers,
        },
        requiresAuth,
        skipTokenRefresh,
      );
    },
    onSuccess: (data, variables) => {
      // Show success toast if configured
      if (successMessage) {
        // You can integrate with your toast library here
        console.log("Success:", successMessage);
      }

      // Invalidate relevant queries
      if (onSuccessInvalidate) {
        const keysToInvalidate = invalidateQueryKey?.length
          ? invalidateQueryKey
          : [["data", apiEndPoint]];

        keysToInvalidate.forEach((key) => {
          queryClient.invalidateQueries({
            queryKey: key,
            refetchType: "active", // Only refetch active queries
          });
        });
      }

      // Custom success handler
      onSuccess?.(data, variables);
    },
    onError: (error) => {
      // Show error toast if configured
      if (errorMessage) {
        console.error("Error:", errorMessage, error);
      } else {
        console.error("Mutation error:", error.message);
      }

      // Custom error handler
      onError?.(error);
    },
    onSettled: () => {
      onSettled?.();
    },
  });
}

// ==================== COMMON MUTATION SHORTCUTS ====================

export function useCreate<TData = any, TVariables = any>(
  apiEndPoint: string,
  options?: Omit<MutationParams<TData, TVariables>, "apiEndPoint" | "method">,
) {
  return useDataMutation<TData, TVariables>({
    apiEndPoint,
    method: "POST",
    successMessage: "Created successfully",
    ...options,
  });
}

export function useUpdate<TData = any, TVariables = any>(
  apiEndPoint: string,
  options?: Omit<MutationParams<TData, TVariables>, "apiEndPoint" | "method">,
) {
  return useDataMutation<TData, TVariables>({
    apiEndPoint,
    method: "PUT",
    successMessage: "Updated successfully",
    ...options,
  });
}

export function usePatch<TData = any, TVariables = any>(
  apiEndPoint: string,
  options?: Omit<MutationParams<TData, TVariables>, "apiEndPoint" | "method">,
) {
  return useDataMutation<TData, TVariables>({
    apiEndPoint,
    method: "PATCH",
    successMessage: "Updated successfully",
    ...options,
  });
}

export function useDelete<TData = any, TVariables = any>(
  apiEndPoint: string,
  options?: Omit<MutationParams<TData, TVariables>, "apiEndPoint" | "method">,
) {
  return useDataMutation<TData, TVariables>({
    apiEndPoint,
    method: "DELETE",
    successMessage: "Deleted successfully",
    ...options,
  });
}

// ==================== FILE UPLOAD HOOK ====================
/**
 * Specialized hook for file uploads (multipart/form-data).
 * Uses the same authentication flow as other hooks.
 */
export function useFileUpload<TData = any>(
  apiEndPoint: string,
  options?: {
    onSuccess?: (data: TData) => void;
    onError?: (error: Error) => void;
    onSettled?: () => void;
    invalidateQueryKey?: QueryKey[];
    successMessage?: string;
    errorMessage?: string;
  }
) {
  const queryClient = useQueryClient();

  // Task: no silent uploads. Every upload surfaces in the global overlay
  // (spinner the instant the tap lands, error card with Retry on failure,
  // system notification when the app is backgrounded at completion).
  // The overlay lives in uploadFeedback.tsx and is mounted once at the
  // app root — individual pages keep their own richer error handling.
  const mutationRef = useRef<
    UseMutationResult<TData, Error, FormData> | null
  >(null);

  const mutation = useMutation<TData, Error, FormData>({
    mutationFn: async (formData) => {
      const trackId = uploadTracker.begin("Uploading");
      try {
        // Get valid token (handles refresh when token/user is missing)
        const token = await ensureAuth();
        if (!token) {
          throw new Error('Not authenticated');
        }

        const doUpload = (authToken: string) =>
          fetch(apiEndPoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${authToken}`,
              // Do NOT set Content-Type – browser will set with boundary
            },
            body: formData,
            credentials: 'include',
          });

        let response = await doUpload(token);

        // Access token may have expired since it was issued (15 min TTL).
        // ensureAuth cannot detect that client-side, so handle the 401 here:
        // refresh once and retry, exactly like baseFetch does for JSON calls.
        if (response.status === 401) {
          const newToken = await refreshShared();
          response = await doUpload(newToken);
        }

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.message || `Upload failed with status ${response.status}`);
        }

        // Handle 204 No Content
        const data = response.status === 204 ? (null as TData) : ((await response.json()) as TData);

        uploadTracker.succeed(trackId);
        return data;
      } catch (error) {
        // The Retry closure re-sends the EXACT same FormData through this
        // same mutation — no re-picking files, no re-entering data.
        uploadTracker.fail(trackId, error, () => {
          mutationRef.current?.mutate(formData);
        });
        throw error;
      }
    },
    onSuccess: (data) => {
      if (options?.successMessage) {
        console.log('Success:', options.successMessage);
      }
      if (options?.invalidateQueryKey) {
        options.invalidateQueryKey.forEach((key) => {
          queryClient.invalidateQueries({ queryKey: key });
        });
      }
      options?.onSuccess?.(data);
    },
    onError: (error) => {
      if (options?.errorMessage) {
        console.error('Error:', options.errorMessage, error);
      } else {
        console.error('File upload error:', error.message);
      }
      options?.onError?.(error);
    },
    onSettled: options?.onSettled,
  });

  mutationRef.current = mutation;
  return mutation;
}

// ==================== AUTHENTICATED FETCH HELPERS ====================
/**
 * Helper function for making authenticated fetch calls outside of React hooks.
 * Use this for imperative API calls (e.g., in event handlers that need immediate feedback).
 * Returns the parsed JSON body; on 401 the token is refreshed once and the
 * request retried before failing.
 */
export async function authFetch<T = any>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  return baseFetch<T>(url, options, true);
}

/**
 * Like authFetch, but returns the raw Response so callers can read headers
 * and consume the body themselves (blobs, CSV/XLSX/PDF downloads, etc.).
 * On 401 the token is refreshed once and the request retried.
 */
export async function authFetchRaw(
  url: string,
  options: RequestInit = {},
): Promise<Response> {
  const token = await ensureAuth();

  const buildInit = (authToken: string | null): RequestInit => {
    const headers: Record<string, string> = {
      ...((options.headers as Record<string, string> | undefined) ?? {}),
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return {
      ...options,
      headers,
      credentials: options.credentials ?? (url.includes('/auth/') ? 'include' : 'omit'),
    };
  };

  let response = await fetch(url, buildInit(token));

  if (response.status === 401) {
    const newToken = await refreshShared();
    response = await fetch(url, buildInit(newToken));
  }

  return response;
}

/**
 * Best-effort server-side logout: asks the backend to clear the httpOnly
 * refresh-token cookie. Errors are swallowed — local cleanup must proceed
 * regardless. Used by every sign-out path so the 7-day refresh cookie does
 * not survive logout in the browser.
 */
export async function serverLogout(): Promise<void> {
  try {
    const token = getAccessToken();
    await fetch(`${import.meta.env.VITE_API_URL}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'include',
    });
  } catch {
    // Ignore — the local clearAuth() still runs.
  }
}

/**
 * Full client-side sign-out shared by every role's pages.
 *
 * Order matters: the server logout must be fired while the access token is
 * still in state (it clears the httpOnly 7-day refresh cookie server-side);
 * the local session (token, user, keep-alive interval, socket) is wiped right
 * after. The server call is fire-and-forget — it must never block or fail the
 * UI redirect, and errors are already swallowed inside serverLogout().
 */
export function performSignOut(): void {
  void serverLogout();
  stopSessionKeepAlive();
  // Wipe the TanStack Query cache BEFORE clearing auth. Query keys carry no
  // user identity, so without this the next account that signs in on the
  // same tab was served the previous account's cached data (most visibly the
  // notification bell: user B briefly saw user A's inbox until the refetch
  // landed). provider.tsx registers the mounted client via
  // registerSignOutCacheClear() — a lazy hook to avoid a module cycle.
  signOutCacheClear?.();
  clearAuth();
}

// ── Sign-out cache hook (wired by provider.tsx, avoids import cycle) ──
let signOutCacheClear: (() => void) | null = null;

/**
 * provider.tsx calls this once at module init with a callback that clears
 * the mounted QueryClient. Kept as an injected callback (instead of a direct
 * import) because provider.tsx already imports from this module — a direct
 * import of the client here would create a circular initialization.
 */
export function registerSignOutCacheClear(fn: () => void): void {
  signOutCacheClear = fn;
}