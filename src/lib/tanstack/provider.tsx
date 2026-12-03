import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@/lib/theme'
import { Toaster } from 'sonner'
import type { ReactNode } from 'react'
import { getLastKnownRoles, onSessionUpdated, registerSignOutCacheClear, revalidateSession } from './dataQuery'
import { isAdminGatePath } from '@/lib/adminGate'
import { UploadFeedbackOverlay } from '@/lib/uploadFeedback'
import { installResumeSync } from './resume-sync'

const SESSION_EXPIRED_MSG = 'Session expired'

// Retry policy for queries.
//
// Client errors (400/401/403/404/409/422...) are permanent for an identical
// request — retrying them only delays the error UI and, for 401s, hammers
// the token-refresh endpoint. 408/429 are client-class but retryable by
// definition, and 5xx + pure network failures (fetch TypeError carries no
// status) are transient — those are exactly the "backend restarting for a
// deploy" cases where an automatic retry turns a random "failed to load"
// into a seamless recovery.
function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 3) return false
  // A dead session is PERMANENT until the user signs in again. Retrying it
  // only multiplied identical "Session expired" errors (each one its own UI
  // noise) and delayed the single redirect to login by the retry backoff.
  // The canonical message now converges every racing query into exactly one
  // cache onError → one redirect, immediately.
  const msg = (error as Error | null)?.message
  if (msg?.includes('Session expired')) return false
  const status = (error as { status?: number })?.status
  if (typeof status === 'number') {
    if (status === 408 || status === 429) return true
    return status >= 500
  }
  return true
}

// Create a client
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      gcTime: 10 * 60 * 1000, // 10 minutes (formerly cacheTime)
      retry: shouldRetryQuery,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
})

// Long-idle resilience: after hours hidden/offline/suspended, ONE silent
// burst revalidates active queries, flushes offline-paused mutations and
// revives the tracking socket (see resume-sync.ts for the full design).
// refetchOnWindowFocus stays false on purpose — quick tab switches must
// stay free of refetch storms; only real "came back later" events fire.
installResumeSync(queryClient)

// Sign-out cache wipe: performSignOut() (dataQuery.ts) invokes this so the
// whole query cache is cleared when any account signs out. Without it the
// next sign-in on the same tab could briefly render the previous account's
// cached data (notification inbox, dashboards) because query keys carry no
// user identity.
registerSignOutCacheClear(() => queryClient.clear())

// ── Authoritative session sync wiring ────────────────────────────────
// Startup: when the app loads with a live session, re-fetch server truth
// (GET /auth/session) so the cached user reflects the CURRENT approval /
// role state — a session cached before an admin action self-heals here
// without a re-login. The notifier mirrors every revalidated snapshot into
// the React Query cache so anything reading ["currentUser"] stays in sync.
// Both are safe at module scope: revalidateSession dedupes, gates on its
// 30s freshness window, and keeps the cached session on any failure.
onSessionUpdated((user) => {
  queryClient.setQueryData(['currentUser'], user)
})
void revalidateSession({ reason: 'app-startup' })

// Global handler: when any query/mutation fails with "Session expired",
// redirect to the correct role-specific login instead of showing a broken retry UI.
queryClient.getQueryCache().config.onError = (error) => {
  if (error?.message?.includes(SESSION_EXPIRED_MSG)) {
    redirectToLogin()
  }
}
queryClient.getMutationCache().config.onError = (error) => {
  if (error?.message?.includes(SESSION_EXPIRED_MSG)) {
    redirectToLogin()
  }
}

let isRedirecting = false
function redirectToLogin() {
  if (isRedirecting) return
  isRedirecting = true

  // Determine the correct sign-in page based on the user's role.
  // clearAuth() has already been called by refreshAccessToken(), so we use
  // getLastKnownRoles() which snapshots roles before the wipe.
  const roles = getLastKnownRoles()

  let loginPath: string
  if (isAdminGatePath(window.location.pathname)) {
    // Expired/absent session ON an admin screen: the visitor is mid-admin-
    // task (they hold an admin URL and passed the gate to get here). The
    // admin sign-in is the only correct target — never let the role
    // snapshot below dump an admin onto the dealer login. The snapshot can
    // be empty (clearAuth already ran) or hold a stale non-admin role from
    // an earlier login in this browser; an authorized non-admin never
    // stays on an admin path anyway (AdminRouteGuard bounces them to their
    // own home before any admin query can 401). "Admins → admin signin,
    // dealers → dealer signin — no mix up."
    loginPath = '/auth/admin-signin?session=expired'
  } else if (roles.includes('DRIVER')) {
    loginPath = '/driver-signin?session=expired'
  } else if (roles.includes('ADMIN')) {
    loginPath = '/auth/admin-signin?session=expired'
  } else {
    // Dealer / customer (PRIVATE_CUSTOMER, BUSINESS_CUSTOMER) or fallback
    loginPath = '/auth/dealer-signin?session=expired'
  }

  // Carry the admin-gate access key across this hard redirect. The gate's
  // early unlock fires at module load, but this window.location.replace()
  // tears the page down mid-flight and cancels that POST — re-firing it on
  // the login page is what actually lands the 30-day gate cookie. Only
  // relevant on gated admin paths; the param is stripped by the gate as
  // soon as the key validates.
  const gateKey = new URLSearchParams(window.location.search).get('key')
  if (gateKey && isAdminGatePath(window.location.pathname)) {
    const target = new URL(loginPath, window.location.origin)
    target.searchParams.set('key', gateKey)
    loginPath = target.pathname + target.search
  }

  window.location.replace(loginPath)
}

interface AppProvidersProps {
  children: ReactNode
}

export function Providers({ children }: AppProvidersProps) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem={false}
      disableTransitionOnChange
    >
      <QueryClientProvider client={queryClient}>
        {children}
        {/* Global upload feedback: instant "Uploading…" pill, error card
            with Retry, backgrounded completion notification. Driven by
            useFileUpload — see uploadFeedback.tsx. */}
        <UploadFeedbackOverlay />
        <Toaster
          richColors
          position="top-center"
          // iPhone / PWA safe-area fix: offset the toast VIEWPORT itself below
          // the notch/status bar (and above the home indicator at the bottom).
          // The previous approach padded the inside of each toast, which left
          // the card's top edge at y=0 — under the notch — so on iPhones the
          // user only saw a colored sliver of the toast. Sonner v2 accepts CSS
          // strings per edge, and env() inside them resolves per-device: 0 on
          // desktop, notch height on iPhone (Safari + installed PWA).
          //
          // The top offset ALSO scales the inset by 2x: on a notched iPhone
          // the toast lands ~130px down — comfortably below the notch, the
          // status bar AND the h-16/h-20 page headers (user asked for lower
          // again), while on desktop/Android (inset = 0) the offset stays
          // 12px exactly as before — the change is iPhone-only in effect.
          offset={{
            top: 'calc(env(safe-area-inset-top, 0px) * 2 + 12px)',
            bottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)',
          }}
          toastOptions={{ className: 'font-sans' }}
        />
      </QueryClientProvider>
    </ThemeProvider>
  )
}