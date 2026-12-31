# ANDROID PWA → GOOGLE PLAY STORE MIGRATION PLAN

**101 Drivers** — Technical Assessment and Controlled Execution Plan for Publishing the Existing PWA on Google Play

| | |
|---|---|
| Document | `ANDROID_PWA_PLAYSTORE_MIGRATION_PLAN.md` |
| Status | Analysis only — no code, schema, dependency, or configuration was modified during production of this document |
| Scope | Existing repository (React/Vite PWA at repo root + NestJS backend in `backend/`) |
| Intended audience | Development team and AI coding agents executing the migration in a controlled manner |
| Requirements researched | Official Android / Google Play documentation, current as of **December 2026** (see §16 for dated sources) |
| Rule | ANALYSIS ONLY. Nothing in this document has been implemented. Every execution step requires explicit human approval per the roadmap in §12. |

---

## Fact-classification legend

Throughout this document every load-bearing statement is tagged:

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Read directly from this repository (file + line referenced) or from an official, dated documentation page listed in §16. |
| **[RECOMMENDATION]** | A judgement or proposal based on verified facts. Not yet implemented; requires team approval. |
| **[UNVERIFIED]** | Could not be confirmed from the repo or official docs. Must be validated during execution before anything depends on it. Explicitly listed so nobody treats it as fact. |

Nothing in this document was invented. Where the repo does not contain a fact (e.g., the production nginx configuration is not in this repository), the document says so instead of assuming.

---

## 1. Executive summary

### 1.1 What was asked

Evaluate whether the existing 101 Drivers Progressive Web App can be published on Google Play as an Android application, compare packaging architectures, identify every required component, and produce a dependency-aware execution plan that another developer or AI agent can follow **without unnecessarily touching the existing production application**.

### 1.2 What the audit found

**The application is an unusually strong TWA candidate. [VERIFIED]** The repository already contains a complete, deliberately engineered PWA — this is not a website that merely has a manifest file:

- A valid web app manifest (`public/manifest.json`) with 8 icon sizes plus **maskable 192px/512px icons**, `display: "standalone"`, `portrait-primary` orientation, theme/background colors, and app shortcuts.
- A mature, hand-maintained service worker (`public/sw.js`, v5.3) with per-deploy cache versioning, content-type guards, network-first navigations, offline cached-shell fallback, and documented incident history driving its design. The build stamps a unique `__BUILD_ID__` into it on every deploy (`vite.config.ts:30-56`).
- Full iOS standalone-PWA treatment (36 `apple-touch-startup-image` splash screens, safe-area handling, standalone overscroll lock, an install-prompt component with iOS instructions), which demonstrates the app already runs correctly in a "no browser UI" standalone context — the same mode a TWA creates on Android.
- A production-hardened frontend (React 19 + Vite 7 + TanStack Router/Query) with route guards, session-refresh logic, socket reconnection, stale-build recovery, and boot watchdogs.

**Authentication will work inside a TWA. [VERIFIED architecture / RECOMMENDATION conclusion]** The app already authenticates against a cross-origin API (`VITE_API_URL` → `api.101drivers.com`) using httpOnly cookies (`SameSite=None; Secure; Domain=.101drivers.com`) **plus** `Authorization: Bearer` token fallbacks, explicitly built for hostile cookie environments (iOS standalone PWA, Safari ITP). A TWA renders the same site through the Chrome network stack with persistent storage, which is a friendlier environment than iOS standalone mode — the existing dual cookie+Bearer design covers it.

**Recommended architecture: Trusted Web Activity generated with Bubblewrap. [RECOMMENDATION]** Rationale in §5–§6. In short: the TWA reuses 100% of the existing frontend with **zero mandatory changes to application code**, requires no new runtime dependency in the web app, keeps one deploy pipeline (deploy the website → the app updates with it), and matches the actual feature set (no current push usage, no background sync, no offline-required writes). Capacitor would duplicate the deployment story and reintroduce WebView quirks the app's service-worker history shows it has already fought; a fully native app would be a rewrite with no demonstrated technical need.

**Mandatory work is concentrated outside the application code. [VERIFIED]** The real work items are:

1. Generate and protect an Android **upload key**; enroll in **Play App Signing**.
2. Publish **Digital Asset Links** (`/.well-known/assetlinks.json`) at `https://101drivers.com` — the repo currently has **no** `.well-known` directory [VERIFIED]. Without it, the TWA degrades to a Custom Tab with a URL bar.
3. Generate the wrapper with **Bubblewrap** (`bubblewrap init` / `bubblewrap build`) against the existing manifest.
4. Meet current **Google Play** requirements: **target API 36 (Android 16)** — mandatory for new apps since **August 31, 2026** [VERIFIED, dated source]; Android App Bundle; Data safety form; privacy policy (exists at `101drivers.com/privacy`); content rating; and — if the developer account is a personal account created after Nov 13, 2023 — a **12-tester, 14-day closed test** before production access [VERIFIED, dated source].
5. One genuine product-policy gap found by this audit: **the application has no account-deletion capability** [VERIFIED — repo-wide search found none]. Play policy requires apps that offer account creation to provide in-app account deletion **and** an external web resource for deletion requests. This must be scheduled as a product task before launch (§9, §12 Phase 8).

### 1.3 What this means for the team, in one paragraph

Deploy a Bubblewrap-generated wrapper that loads the existing website fullscreen. The frontend needs **no mandatory code changes** — the only web-repo changes recommended are a small optional manifest enrichment (`id`, screenshots) and adding `public/.well-known/assetlinks.json` once the signing fingerprint exists. All backend, auth, database, service-worker, and deployment behavior stays untouched. The dominant risks are administrative (Play Console forms, signing hygiene, the 14-day closed test) and two existing-but-out-of-scope security weaknesses documented in §8.4 that this migration deliberately does not fix in the same change set.

### 1.4 Effort shape

| Track | Effort | Notes |
|---|---|---|
| Web repo changes | ~0.5 day | Optional manifest enrichment + `assetlinks.json` placement; nothing else |
| Android wrapper (Bubblewrap) | ~1 day | Tooling setup, `init`, `build`, device validation |
| Signing / Play Console setup | ~1–2 days + calendar time | Upload key, Play App Signing, closed-test window (14 days) |
| Store listing / policy forms | ~1–2 days | Data safety, content rating, listings, deletion flow decision |
| Testing (§11) | ~2–3 days | On-device matrix across dealer / driver / admin roles |

---

## Table of contents

1. Executive summary
2. Current architecture *(verified facts + Diagram 1)*
3. Existing PWA implementation audit
4. PWA readiness assessment
5. Packaging architecture comparison
6. Recommended architecture *(Diagram 2)*
7. Android integration requirements *(Diagrams 3, 5)*
8. Authentication and security assessment *(Diagram 4)*
9. Device compatibility matrix
10. Google Play technical requirements
11. Testing strategy
12. Detailed implementation roadmap *(Diagrams 7, 9)*
13. File-level change plan
14. Build and release process *(Diagrams 6, 8)*
15. Risks and mitigations
16. Official documentation references

Appendices:
- A. Exact existing files that need changes
- B. Files that should remain untouched
- C. Proposed future Android wrapper directory structure
- D. Implementation dependency graph *(also rendered in §12)*
- E. Developer execution checklist

---
## 2. Current architecture

Everything in this section was read directly from the repository. File paths are relative to the repo root.

### 2.1 Repository layout

```
repo/
├── package.json, vite.config.ts, tsconfig.json, tailwind.config.ts   ← frontend project root
├── index.html                     ← SPA shell: SEO head patch, iOS PWA tags, SW registration, boot watchdogs
├── public/                        ← copied verbatim into dist/ by Vite
│   ├── manifest.json              ← web app manifest
│   ├── sw.js                      ← service worker v5.3 (BUILD_ID-stamped at build)
│   ├── icons/icon-*.png           ← 72/96/128/144/152/192/384/512 px + maskable 192/512
│   ├── splash/*.png               ← 36 iOS launch screens (18 devices × portrait/landscape)
│   ├── apple-touch-icon.png, favicon.ico, robots.txt, sitemap.xml, BingSiteAuth.xml
├── src/                           ← React application
│   ├── main.tsx                   ← entry: error capture → router → providers
│   ├── routes/                    ← TanStack Router file-based routes (routeTree.gen.ts, 2,935 lines)
│   ├── lib/                       ← auth (betterAuth/), data layer (tanstack/), socket, device, storage
│   ├── components/                ← shared UI, auth guards, PWA install prompt
│   └── hooks/                     ← data + device hooks
├── scripts/                       ← generate-sitemap.mjs (wired as prebuild), prerender.cjs (NOT wired), tests
├── docs/                          ← admin/, auth/, billing-runbook.md, stripe-live-checklist.md
└── backend/                       ← NestJS application (separate project)
    ├── src/main.ts                ← bootstrap: CORS, cookies, prefix, better-auth mount, Stripe raw body
    ├── src/better-auth/           ← better-auth instance, env, Nest-side controllers
    ├── src/auth/                  ← legacy JWT auth (login, refresh, logout) + guards
    ├── src/gateways/tracking.gateway.ts ← Socket.IO namespace /tracking
    ├── prisma/schema.prisma + migrations/
    ├── Dockerfile, docker-compose.yml, docker-compose.dev.yml, entrypoint.sh
    └── package.json
```

**[VERIFIED]** There is **no** `android/`, `ios/`, `capacitor.config.*`, `twa-manifest.json`, `bubblewrap` artifact, `assetlinks.json`, or `.well-known/` directory anywhere in the repo. No prior wrapper work exists.

### 2.2 Frontend stack [VERIFIED — `package.json`]

| Component | Version | Role in this assessment |
|---|---|---|
| React / react-dom | ^19.2.0 | UI |
| Vite | ^7.1.7 | Build; stamps `__BUILD_ID__` into `dist/sw.js` at closeBundle |
| TypeScript | ^5.7.2 | Language |
| @tanstack/react-router | ^1.132.0 | File-based routing, auto code splitting (`vite.config.ts:62-65`) |
| @tanstack/react-query | ^5.90.20 | Server state; retries; resume-sync |
| better-auth (client) | ^1.7.21 | Social sign-in + bearer sessions |
| socket.io-client | ^4.8.3 | Realtime `/tracking` namespace |
| @react-google-maps/api | ^2.20.8 | Maps (runtime `LoadScript`, `VITE_GOOGLE_MAPS_API_KEY`) |
| @stripe/react-stripe-js + stripe-js | ^6.4.0 / ^9.6.0 | PaymentElement + PaymentIntent confirmation |
| tailwindcss | ^4.0.6 + shadcn components | UI system |
| browser-image-compression | ^2.0.2 | Client-side image compression before upload |
| react-snap | ^1.23.0 | **Installed but not wired** — `scripts/prerender.cjs` exists, no `postbuild` script [VERIFIED] |
| web-vitals | ^5.1.0 (devDep) | **Dormant** — `src/main.tsx:110` calls `reportWebVitals()` with no callback, so nothing is measured [VERIFIED] |

Dev server: `vite --port 3000`. Build: `vite build` (+ `prebuild` runs `scripts/generate-sitemap.mjs`).

### 2.3 Backend stack [VERIFIED — `backend/`]

- **NestJS** (module-per-domain; Amplication-style `base/` classes + hand-written overrides), global REST prefix `api` (`backend/src/main.ts:49`), GraphQL (Apollo) at `/graphql`.
- **Prisma ORM** + **PostgreSQL** (compose runs `postgres:12`; datasource env var `DB_URL`).
- **Dual authentication** (details §2.5): better-auth mounted raw at `/api/better-auth`, plus a legacy JWT flow under `/api/auth/*`; a hybrid guard checks better-auth first, then the legacy JWT.
- **Stripe**: PaymentIntents server-side (`backend/src/payment/stripe-payment.controller.ts`), public webhook `/api/stripe/webhook` (raw body parser, `main.ts:25`).
- **Socket.IO gateway** `@WebSocketGateway({ namespace: "/tracking" })` — driver location ingestion + room events.
- Port: `PORT` env, default 6000 (`main.ts:17`), Dockerfile sets `ENV PORT=3000`. Docker image: `node:22` build → `node:22-slim` runtime, non-root user; `entrypoint.sh` runs `npx prisma db push --skip-generate --accept-data-loss` when `DB_URL` is set, then `exec node ./dist/main.js` **[VERIFIED — note: this is an existing risky pattern, out of scope for this migration, flagged in §15]**.
- Health checks: `GET /api/_health/live` (204) and `GET /api/_health/ready` (DB query) [VERIFIED].
- No Redis, no queues, no background workers beyond Nest schedulers [VERIFIED — no Redis in any compose file].

### 2.4 Production topology [VERIFIED facts + UNVERIFIED infra]

What the repo proves:

- The frontend is a **static SPA** deployed from `dist/`; the service worker's comments state that nginx serves it with an SPA fallback and that "nginx returns 200 + index.html for missing files" (`public/sw.js:299-305`), so an nginx reverse proxy fronts the site in production. **The nginx configuration itself is NOT in this repository** — its location must be confirmed with the ops owner before touching anything (Phase 4 of the roadmap). [VERIFIED comment / UNVERIFIED config]
- CORS is explicitly allowlisted to `https://101drivers.com` and `https://www.101drivers.com` with `credentials: true` (`backend/src/common/cors-cookie.util.ts:15-18,51`) — so the production frontend origin is `101drivers.com`.
- All frontend API calls use `${import.meta.env.VITE_API_URL}/api/…` (277 usages) — an **absolute cross-origin base**. `VITE_API_URL` is injected at build time and is not committed to the repo [VERIFIED absence]. Strong evidence it is `https://api.101drivers.com`: sitemap generator default (`scripts/generate-sitemap.mjs:18`) and auth docs (`docs/auth/better-auth-drivers.md:25`). [RECOMMENDATION to confirm at execution time]
- HTTPS is terminated upstream of the backend (cookies derive `secure` from `x-forwarded-proto`, `cors-cookie.util.ts:104`). [VERIFIED code / UNVERIFIED infra]

**Production shape therefore is:**

```
Browser/TWA ──https──▶ 101drivers.com (nginx, static dist/ + SPA fallback)
    │  XHR/fetch (cross-origin, credentials) ──https──▶ api.101drivers.com ──▶ NestJS :3000 ──▶ PostgreSQL 12
    │  WebSocket wss (same API host) ──▶ Socket.IO /tracking namespace
    └─ external: js.stripe.com, maps.googleapis.com, accounts.google.com, wa.me, tel:, sms:
```

### 2.5 Authentication and session management [VERIFIED]

Two coexisting systems, unified by a hybrid guard:

**A. Better Auth** (`backend/src/better-auth/create-better-auth.ts`, mounted at `/api/better-auth`):
- Prisma adapter; DB-backed `Session`/`Account`/`Verification` tables (migration `20261111193000_better_auth_identity`).
- Session 30 days, 5-minute cookie cache; cookie prefix `101d`; prod attributes `SameSite=None; Secure` (`ba-env.ts:127-128`); no `domain` attribute set on BA cookies [VERIFIED].
- `bearer()` plugin → `Authorization: Bearer <session token>` support, explicitly for Safari/iOS-PWA contexts (`create-better-auth.ts:220-224`).
- Social providers (env-conditional, names only): Google, Microsoft, Apple, Yahoo. Frontend buttons: `src/components/auth/SocialAuthButtons.tsx` → `authClient.signIn.social(...)` → lands on `/auth/social-callback`.
- Frontend client `src/lib/betterAuth/auth-client.ts`: `baseURL: ${VITE_API_URL}/api/better-auth`, `credentials: "include"`; the session token captured via `getSession()` is kept **in memory only**, never localStorage.

**B. Legacy JWT** (`backend/src/auth/`):
- Access token ~15 min, refresh token 30 days, refresh rotation on `GET /api/auth/refresh-token` (cookie **or** `x-refresh-token` header fallback — the fallback exists precisely because iOS standalone PWA / Safari ITP block cross-site cookies; CORS allowlists that header, `cors-cookie.util.ts:61-65`).
- Cookies `accessToken` / `refreshToken`: `httpOnly`, `secure`, `SameSite=None` (https), `Domain=.101drivers.com` (`cors-cookie.util.ts:86-120`) — **a parent-domain cookie, so it is shared between `101drivers.com` and `api.101drivers.com`** (same-site, eTLD+1).
- Frontend persists `accessToken`/`refreshToken`/`currentUser` in localStorage via `safeStorage` (`src/lib/tanstack/dataQuery.ts:16-25`), attaches `Authorization: Bearer` to non-auth API calls (`credentials: "omit"` except `/auth/*` and better-auth calls, `dataQuery.ts:381-392`).
- Single-flight refresh with a 5-second success cooldown (`REFRESH_COOLDOWN_MS`), proactive keep-alive + refresh on `visibilitychange`; dead sessions converge to one role-aware redirect (`provider.tsx:83-138`).

**C. Hybrid guard**: `backend/src/auth/jwt/jwtAuth.guard.ts` validates a better-auth session first (fresh DB read), falls back to the legacy JWT. Socket auth (`WsJwtGuard`) accepts **legacy JWT only** — better-auth sessions do not authenticate the Socket.IO handshake [VERIFIED — relevant to §9 matrix].

**Practical consequence for TWA:** every mechanism the app uses (parent-domain httpOnly cookies, Bearer headers, localStorage persistence, in-memory BA session) is a *standard browser* mechanism. A TWA renders the page through the user's browser engine with its own persistent storage partition — no iOS-ITP-style cookie blocking applies. The architecture already contains the fallbacks that would paper over any residual cookie issue.

### 2.6 Runtime flow: browser launch → termination [VERIFIED]

1. **Launch / navigation** — nginx serves `index.html` for any path (SPA fallback). A 620-line shell includes a boot-time per-route head patch (SEO, 17 public routes), pre-paint theme script, boot watchdogs, iOS PWA tags, and the SW registration script.
2. **Service worker registration** — `index.html:604-617`, production-only (skips localhost), scope defaults to `/`. `sw.js` v5.3: install precaches static assets (icons, logo, 36 splash PNGs, index.html) with `skipWaiting()`; activate wipes every cache bucket not belonging to this deploy's `BUILD_ID`; fetch handler is **network-first for navigations** (1.5 s timeout → cached shell), cache-first with background refresh for subresources, content-type-guarded; never intercepts `/api/`, `/sw.js`, cross-origin, or Vite dev assets.
3. **App boot** — `src/main.tsx`: `installErrorCapture()` → `createRouter` (TanStack Router; route guards run) → `Providers` (ThemeProvider → QueryClientProvider → Toaster) → render; `window.__APP_BOOTED__ = true` arms the watchdogs.
4. **Routing & guards** — role-based: `DealerRouteGuard` / `DriverRouteGuard` / `AdminRouteGuard` (component-level, sync localStorage checks) + a `beforeLoad` admin gate (shared-secret door `/api/admin-gate/unlock`) on `/admin*`.
5. **Session restore** — localStorage `accessToken`/`currentUser`; if expired → single-flight refresh; if better-auth session → in-memory `getSession()`. On 401 "Session expired" → role-aware redirect to the matching sign-in route.
6. **API communication** — `fetchWithTimeout` (30 s AbortController) → `${VITE_API_URL}/api/...` with Bearer; cookies ride on `/auth/*`; TanStack Query manages caching/retries (max 3, never on session-expired, only on 408/429/5xx/network).
7. **Realtime** — Socket.IO singleton to `VITE_WS_URL || VITE_API_URL` + namespace `/tracking`, JWT in `socket.auth.token`, room registry rejoins on reconnect.
8. **Termination** — there is no persistent client process: tab/app close ends the session; on resume, `resume-sync.ts` fires an invalidation burst + `resumePausedMutations()` + socket nudge (on visibility after ≥5 min hidden, `pageshow`, or `online`). The SW remains registered; caches persist for offline launches.

### 2.7 Environment configuration [VERIFIED — names only]

Frontend (build-time, `import.meta.env`): `VITE_API_URL` (277 uses), `VITE_GOOGLE_MAPS_API_KEY` (26), `VITE_WS_URL` (socket fallback), `VITE_APP_STORE_URL` + `VITE_PLAY_STORE_URL` (consumed by the existing `/download` route — **currently unset placeholders for exactly this project's store step**), `VITE_CLIENT_LOG_URL` (optional error-log flush), `VITE_STRIPE_PUBLISHABLE_KEY` (fallback; the publishable key is normally fetched from `GET /api/payments/stripe/config`).

Backend (`backend/.env.example`, names only): `PORT`, `NODE_ENV`, `DATABASE_URL`/`DB_URL`, `JWT_SECRET_KEY`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_POSTPAID_PRICE_ID`, `SMTP_*`, `101_DOMAIN`, `ROOT_DOMAIN`, `ADMIN_GATE_SECRET`, `BETTER_AUTH_ENABLED/SECRET/URL/FRONTEND_ORIGIN/TRUSTED_ORIGINS`, `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET/TENANT_ID`, `APPLE_CLIENT_ID/PRIVATE_KEY/KEY_ID/TEAM_ID/CLIENT_SECRET`, `YAHOO_CLIENT_ID/SECRET`, `SSN_ENCRYPTION_KEY`, `IDENTITY_HASH_PEPPER`, `PUBLIC_APP_DOWNLOAD_URL`, `FRONTEND_URL`, `SERVE_STATIC_ROOT_PATH`, `GRAPHQL_PLAYGROUND`, `GRAPHQL_INTROSPECTION`.

**No new environment variables are required by the recommended TWA approach.** [RECOMMENDATION — §6]

### 2.8 Diagram 1 — Current application architecture [VERIFIED]

```mermaid
flowchart TB
    subgraph CLIENT["User device (browser or iOS standalone PWA today)"]
        SHELL["index.html SPA shell<br/>SEO head patch, iOS PWA tags, boot watchdogs"]
        SW["Service Worker sw.js v5.3<br/>per-deploy BUILD_ID cache buckets<br/>network-first navigations, offline shell"]
        APP["React 19 + Vite 7 SPA<br/>TanStack Router + Query<br/>role guards: dealer / driver / admin"]
        AUTHLIB["Auth layer<br/>localStorage tokens + in-memory better-auth session<br/>Bearer headers + httpOnly cookies"]
        SOCKET["Socket.IO client<br/>namespace /tracking"]
    end

    subgraph EDGE["Production edge (NOT in this repository)"]
        NGINX["nginx reverse proxy<br/>static dist + SPA fallback<br/>HTTPS termination"]
    end

    subgraph APIHOST["api.101drivers.com (cross-origin, same-site)"]
        NEST["NestJS :3000<br/>REST prefix /api + GraphQL /graphql"]
        BA["better-auth mount /api/better-auth<br/>DB sessions, bearer plugin"]
        JWT["Legacy JWT /api/auth/*<br/>access 15m + refresh 30d rotation"]
        STRIPE["Stripe controllers<br/>PaymentIntents + webhook"]
        GW["Socket.IO gateway<br/>/tracking, per-message JWT guard"]
        PRISMA["Prisma ORM"]
    end

    DB[("PostgreSQL 12")]
    EXT["External services<br/>Stripe API, Google Maps JS,<br/>OAuth providers, SMTP, WhatsApp link"]

    SHELL --> SW
    SHELL --> APP
    APP --> AUTHLIB
    APP --> SOCKET
    APP -- "https://101drivers.com (static dist)" --> NGINX
    NGINX -- "serves index.html for any path" --> SHELL
    AUTHLIB -- "fetch + cookies + Bearer" --> NEST
    SOCKET -- "wss" --> GW
    NEST --> BA
    NEST --> JWT
    NEST --> STRIPE
    NEST --> PRISMA
    PRISMA --> DB
    APP -- "runtime scripts" --> EXT
    NEST -- "server-side" --> EXT
```

**[VERIFIED]** Static assets and `index.html` come from `101drivers.com`; all API traffic goes cross-origin to the API host with `credentials: "include"` on auth endpoints and Bearer tokens elsewhere. The service worker deliberately never caches `/api/` responses (`public/sw.js:283`).

---
## 3. Existing PWA implementation audit

Every claim below was verified against the named file. The audit asked "what exists", not "what a PWA usually has".

### 3.1 Web App Manifest — `public/manifest.json` [VERIFIED]

| Property | Value | Assessment |
|---|---|---|
| `name` / `short_name` | `"101 Drivers"` / `"101 Drivers"` | Valid; short_name ≤ 12 chars as Android launcher prefers |
| `description` | Marketplace description | Present |
| `id` | **absent** | Missing. Not required for TWA (Bubblewrap supplies the Android `applicationId`), but recommended so the installed-PWA identity is stable if `start_url` ever changes |
| `scope` | **absent** | Defaults to the manifest's directory (`/`) — effective scope is the whole origin. Correct as-is; Bubblewrap derives the TWA scope from it |
| `start_url` | `"/?source=pwa"` | Valid; query marker lets analytics distinguish PWA launches. TWA-safe |
| `display` | `"standalone"` | Correct for TWA |
| `orientation` | `"portrait-primary"` | TWA will lock portrait on Android — matches the iOS splash-screen investment. Acceptable; see §4 F-09 |
| `theme_color` / `background_color` | `#f8fafc` / `#f8fafc` | Both present (index.html additionally declares dark-mode `#0f172a` via media queries — the manifest uses the light value only) |
| `icons` | 72/96/128/144/152/192/384/512 px, `purpose: "any"` **plus** 192 and 512 `purpose: "maskable"` | Complete. 512 px + maskable are exactly what Bubblewrap needs for the Android launcher icon and adaptive icon |
| `screenshots` | `[]` | Empty — richer install UI (and Play listing material) unused |
| `shortcuts` | Dealer Dashboard (`/auth/dealer-signin?userType=dealer`), Driver Portal (`/driver-signin`) | Valid; Bubblewrap can carry these into Android app shortcuts |
| `related_applications` / `prefer_related_applications` | `[]` / `false` | Correct — nothing to suppress once the Play app exists (this value is also what *prevents* Chrome's "related app" nag when the Play app ships; keep it) |

**Manifest accessibility**: served from `public/` → copied to `dist/` → `https://101drivers.com/manifest.json`, referenced from `index.html:147` via `<link rel="manifest" href="/manifest.json">`. Same-origin, no CORS issue. [VERIFIED]

### 3.2 Service worker — `public/sw.js` (v5.3) [VERIFIED]

- **Lifecycle**: `install` precaches 13 static assets + 36 splash images, always `skipWaiting()` even if precache partially fails; `activate` deletes every cache bucket whose name does not embed the current deploy's `BUILD_ID`, then `clients.claim()`.
- **Versioning**: `__BUILD_ID__` placeholder replaced at build time by the `serviceWorkerBuildStamp()` Vite plugin (`vite.config.ts:30-56`) with a UTC timestamp; if stamping ever fails the SW degrades to constant cache names and still works. Per-deploy cache buckets + activate-time wipe is the mechanism that kills the historical "mixed chunks from multiple deploys crash installed PWAs" failure class documented in the file header.
- **Strategies**: navigations = network-first with `NAV_TIMEOUT_MS = 1500`, cached-shell fallback (dual-put to the request key and `/index.html`), `fetchWithRetry` (400 ms/1200 ms) bridging wake-from-idle radio reconnects; subresources = cache-first + background refresh, both gated by `contentTypeMatchesRequest` (an HTML body stored under a `.js` URL is treated as poison, evicted on sight). First visit with nothing cached: waits on network without timeout.
- **Exclusions**: non-GET, `/api/*` (always fresh), `/sw.js` itself, cross-origin origins, Vite dev-asset signatures.
- **Offline behavior**: cached app shell opens offline; data-bearing screens will show their existing error/offline cards (RouteErrorScreen has a dedicated offline state; no global offline banner exists).
- **Push/sync handlers exist**: `push` shows a hardcoded notification; `sync` logs only. **Neither is reachable in practice: the app never calls `pushManager.subscribe()` and never registers a sync tag** [VERIFIED — no subscription code in `src/`]. The only notifications actually used today are local ones: `src/lib/uploadFeedback.tsx` uses the SW registration's `showNotification` for background upload progress. Notification click handling opens `/`.
- **Registration**: `index.html:604-617`, production-only, no explicit scope (defaults to `/`).

### 3.3 Icons and assets [VERIFIED]

- `/icons/icon-{72,96,128,144,152,192,384,512}.png` (all referenced by the manifest), `/icons/car.png`, `/icons/car.svg`, `/apple-touch-icon.png` (plus 3 more sizes linked in index.html), `favicon.ico`, `/assets/101drivers-logo.jpg`.
- 36 pre-generated iOS splash PNGs in `/splash/` wired via `apple-touch-startup-image` media queries (`index.html:109-144`) and precached by the SW. A generator script `scripts/gen_splash.py` is referenced in a `sw.js` comment but is **not present in the repo** [VERIFIED absence — regenerate-by-script is not currently possible from this repo].
- No Android-specific assets exist (adaptive-icon foreground, Play feature graphic, screenshots) — Bubblewrap derives what it needs from the 512 px icon; store-listing assets are a human task (§12 Phase 8).

### 3.4 Application shell — `index.html` (620 lines) [VERIFIED]

- Primary SEO meta + boot-time per-route head patch (17 public routes), canonical `https://101drivers.com`.
- iOS PWA surface: `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style=black-translucent`, `apple-mobile-web-app-title`, `mobile-web-app-capable`, `format-detection=telephone=no`, 4 apple-touch-icon sizes, 36 startup images.
- `theme-color` ×2 with `prefers-color-scheme` media queries.
- **No Content-Security-Policy meta tag** [VERIFIED absence — assessed in §8.4].
- Preconnect hints to fonts.googleapis.com, fonts.gstatic.com, maps.googleapis.com, js.stripe.com. No third-party script tags; Maps/Stripe load at runtime from app code.
- Boot watchdogs: guarded one-shot reload on `vite:preloadError`/asset error, 10 s boot watchdog (`__APP_BOOTED__`), 25 s escalation that unregisters SWs and wipes caches.
- Viewport: `width=device-width, initial-scale=1.0, viewport-fit=cover` + `env(safe-area-inset-*)` body padding and a `@media (display-mode: standalone)` overscroll lock in `styles.css:214` — already tuned for standalone contexts.

### 3.5 Install UX and device detection [VERIFIED]

- `src/components/pwa/PWAInstallPrompt.tsx` (mounted in `__root.tsx`): captures `beforeinstallprompt`, prompts after 2 s, handles `appinstalled`, hides when standalone (`display-mode` media query or `navigator.standalone`), shows an iOS "Add to Home Screen" instruction sheet, persists dismissal 7 days (`pwa-install-dismissed`).
- `src/lib/device.ts`: touch/desktop detection, `x-device-touch` header for the mobile-only signup gate; `use-mobile.ts` / `useIsDesktop.ts` for responsive behavior; driver signup is intentionally mobile/tablet-only with a backend UA gate mirror.
- On Android-in-TWA this component will correctly hide (TWA reports standalone display-mode) — the native install prompt never fires inside the store app, which is the desired behavior.

### 3.6 What the app does *not* have (verified absences)

No push subscription, no background-sync registration, no Web Share Target, no `launch_handler`, no `display_override`, no `.well-known/`, no app-store URLs configured (placeholders only), no offline banner component, no CSP. Each absence is assessed in §4 — none is a TWA blocker.

---

## 4. PWA readiness assessment

Verdict: **ready to package with TWA today; a short list of low-risk, high-value refinements recommended; zero mandatory frontend changes.** [RECOMMENDATION]

### 4.1 Findings table

| # | Finding | Existing implementation | Problem | Recommended solution | Priority | Files involved |
|---|---|---|---|---|---|---|
| F-01 | Manifest identity | No `id` field | Installed-PWA identity is derived from `start_url`; brittle if start URL changes later; Bubblewrap asks for it during `init` anyway | Add `"id": "/"` (or `"/?source=pwa"`-free canonical). One-line, additive, safe for existing installs | **MEDIUM (recommended)** | `public/manifest.json` |
| F-02 | Maskable icons | 192 + 512 with `purpose: "maskable"` present | None | Keep untouched; Bubblewrap consumes the 512 maskable for the Android adaptive icon | — (no change) | — |
| F-03 | Service worker | v5.3 network-first navigations, per-deploy buckets, content-type guard | None for TWA. TWA loads the same SW; updates flow naturally on next launch because navigations are network-first | **Do not change.** This SW was hardened specifically because of installed-PWA incidents; every §4 item below is cosmetic by comparison | — (no change) | — |
| F-04 | Offline shell | Cached `index.html` + assets; data screens show error/offline cards | Acceptable by design: the app is online-first (marketplace with live pricing/tracking). No offline-required writes exist | No change. Add an offline banner only as a future enhancement (out of scope here) | LOW | — |
| F-05 | Splash / launch | iOS: 36 static startup images. Android: manifest `background_color` + icon (Bubblewrap generates a splash for Android <12; Android 12+ uses the system splash from the launcher icon) | iOS-perfect, Android-baseline | Validate Android 12+ system splash looks right after `bubblewrap init`; adjust launcher icon if needed | **MEDIUM** | wrapper only (`android/`, not web) |
| F-06 | `screenshots` | Empty array | Richer install dialog unused; Play listing needs its own screenshots anyway (separate Play-Console assets) | Optional: add 2–3 mobile form-factor screenshots to the manifest when store listing art is produced | LOW | `public/manifest.json` |
| F-07 | App shortcuts | 2 shortcuts (dealer/driver sign-in) | None | Keep; confirm Bubblewrap carried them into Android shortcuts during `init` review | LOW | wrapper only |
| F-08 | HTTPS | Production is HTTPS end-to-end (Secure cookies enforced, `x-forwarded-proto` logic) | None — TWA hard requirement met | None | — | — |
| F-09 | Orientation lock | `portrait-primary` in manifest | iPads / landscape use cases are excluded from the installed experience by design; no landscape CSS exists | Keep as-is (matches iOS splash investment). Revisit only if a landscape product need emerges | LOW | — |
| F-10 | Deep links | SPA routes + nginx fallback serve any path; no intent filters / assetlinks exist | Android app won't open `https://101drivers.com/...` links until App Links are configured | Phase 4: publish `assetlinks.json`; Bubblewrap generates the intent filter for the scope | **HIGH** (required for TWA verification) | new `public/.well-known/assetlinks.json`; wrapper |
| F-11 | Auth persistence | localStorage tokens + httpOnly parent-domain cookies + Bearer fallbacks; single-flight refresh; resume-sync | None expected in TWA (Chrome network stack, persistent storage). Session-cookies-across-TWA-relaunch must be observed on device | Phase 6 test T-04 explicitly validates it; no code change anticipated | — (test only) | — |
| F-12 | Network failure handling | fetchWithTimeout 30 s; query retries (408/429/5xx/network only); SW fetch retry; RouteErrorScreen offline card; resume-sync burst; socket reconnection 2–60 s | None material | None | — | — |
| F-13 | Loading states | Router `defaultPendingComponent` (150/300 ms), skeleton/overlay patterns, upload progress overlay + local SW notifications | None | None | — | — |
| F-14 | Error handling | errorCapture (20-entry local log, optional `VITE_CLIENT_LOG_URL` flush); stale-build escalation incl. SW unregister + cache wipe | None | None | — | — |
| F-15 | web-vitals | `reportWebVitals()` called without a callback — dormant | No metrics collected (pre-existing state, unrelated to Play) | Optional future ticket; **do not bundle into migration** | LOW (defer) | `src/main.tsx` |
| F-16 | CSP | No CSP meta or headers (repo-verifiable) | Existing exposure, unchanged by TWA; changing it risks breaking Maps/Stripe/socket inline loads | Out of scope for this migration — separate hardening ticket with staged headers | DEFER (§8.4) | — |
| F-17 | Account deletion | **No account-deletion feature exists anywhere** (verified by repo-wide search) | Play policy: apps with account creation must offer in-app deletion + an external web deletion resource | Product task before launch: minimal in-app deletion flow (or documented request path meeting policy) + web resource + Data safety alignment | **HIGH** (policy) | product/backend (separate task) |
| F-18 | Store URL placeholders | `/download` route reads `VITE_APP_STORE_URL` / `VITE_PLAY_STORE_URL`; backend returns `PUBLIC_APP_DOWNLOAD_URL \|\| https://101drivers.com/download` | Once the app is live these should point to the real listing | Post-approval env change + rebuild (Phase 8) | LOW | deploy env only |
| F-19 | `display-mode: standalone` CSS lock | Overscroll chaining disabled in standalone only | None in TWA (it reports standalone → behavior matches installed PWA) | None | — | — |
| F-20 | Manifest `theme_color` | Light `#f8fafc` only; index.html has a dark variant | Android splash/status bar uses the manifest value; dark-mode Android users get a light-tinted app bar in the wrapper | Optional: consider a dark `theme_color` media query in the manifest later; cosmetic | LOW | `public/manifest.json` |

### 4.2 Google's TWA quality criteria, checked [VERIFIED against manifest/code]

| Criterion | Status |
|---|---|
| Served over HTTPS with a valid cert | PASS (Secure cookies enforced in prod) |
| Valid manifest with `name`, icons ≥ 144px, `start_url` | PASS (8 sizes, 512 maskable) |
| Service worker with fetch handler (installability) | PASS (v5.3) |
| Display mode standalone (or fullscreen/minimal-ui) | PASS |
| No `prefer_related_applications: true` | PASS (`false`) |

### 4.3 Explicit non-changes

Per the strict rules of this engagement, the following working implementations must **not** be touched during this migration: `public/sw.js` (entire file), `vite.config.ts` SW-stamp plugin, `index.html` (all tags/scripts), `src/lib/tanstack/dataQuery.ts` (auth/refresh), `src/lib/betterAuth/*`, `src/lib/socket.ts`, all route guards, the nginx deployment (unknown location — coordinate with ops only for `assetlinks.json` delivery). See Appendix B.

---
## 5. Packaging architecture comparison

Three candidate architectures were evaluated **against this specific codebase** — not against a generic checklist.

### 5.1 The decisive facts about our app [VERIFIED]

1. It is already an installable, offline-shell PWA with 100% of its UI, state, auth, and realtime logic in browser-standard APIs.
2. It already runs fullscreen-without-browser-UI in production (iOS standalone), and its cookie/Bearer auth stack was hardened for exactly that hostile environment.
3. Its frontend is **continuously deployed** (nginx swap of `dist/`; SW network-first navigations guarantee devices get the new shell on next launch). Any architecture that forks this story (bundled WebView assets) or slows it down is a regression.
4. Feature inventory (§9) needs: geolocation, camera (getUserMedia + capture inputs), file upload/download, WebSockets, Google Maps JS, Stripe Elements + 3DS redirect return, OAuth redirect flows, `tel:`/`sms:`/`wa.me`/maps external intents, IndexedDB. It does **not** need: push (unused today), background sync (stub only), background execution, Bluetooth/NFC, Play Billing (payments are for a physical service, see §10.5).
5. Team surface: one React/Vite codebase; no Kotlin/Java expertise in evidence in the repo; no CI/CD in the repo (deploys appear manual/external).

### 5.2 Option scoring

| Criterion | TWA (Bubblewrap) | Capacitor | Fully native |
|---|---|---|---|
| Implementation complexity | **Low**: CLI generates a ~5-file wrapper from our existing manifest | Medium-high: new native project, Capacitor runtime, plugin wiring per API, build pipeline | **High**: full rewrite of every screen and flow |
| Frontend reuse | **100%** — the site *is* the app | 100% of code but re-hosted inside a WebView (assets bundled or remote-loaded) | ~0% |
| Deploy story | **Unchanged** — deploy the website; app updates on next launch | Forked: either rebuild+resubmit native for every change (bundled) or remote-loading WebView (loses offline-first, breaks SW assumptions, App Store/Play review friction) | Forked forever |
| Auth compatibility | **Native fit**: real Chrome network stack, persistent cookie store, OAuth via Custom Tabs — the app's existing cross-origin cookie+Bearer design was built for this | Fragile: WebView cookie handling differs per Android version; SFA/OAuth redirects need manual wiring; Stripe 3DS in WebView needs care; iOS-equivalent quirks the team already knows from Safari | Requires re-implementing sessions natively |
| Native APIs (push, background, etc.) | Delivered via browser stack + optional delegation services; push unused today | Full plugin ecosystem (bigger than TWA's) | Complete |
| Maintenance overhead | **Minimal**: wrapper is ~5 config files + icons; Chrome updates the runtime | Ongoing: Capacitor/Gradle/WebView upgrades, plugin drift, dual release cadence | Ongoing: two product codebases |
| Security | Browser-patched engine, no custom native code to audit; host app cannot read web state | App owns the WebView: CSP/origin hygiene, plugin attack surface, file-access flags are the app's problem | App owns everything |
| Performance | Browser engine, GPU-accelerated, identical to Chrome | WebView engine (fine, but a different, slower-to-update runtime) | Best possible |
| Offline | Existing SW strategy applies as-is | Bundled-assets strategy conflicts with the per-deploy SW `BUILD_ID` design (§5.2 facts #3) | Full offline redesign |
| Google Play compatibility | Purpose-built for Play; well-trodden | Supported, but each app is a normal native app subject to full review | Supported |
| Match to actual feature needs | **Exact** | Over-provisioned | Grossly over-provisioned |

### 5.3 Why Capacitor is *not* recommended here [RECOMMENDATION, justified]

Capacitor would force one of two anti-patterns for this codebase:

- **Bundling `dist/` into the APK** collides with the service worker's per-deploy `__BUILD_ID__` design: the SW assumes the web root is replaced on every deploy and actively caches *network-first* to avoid stale shells. Bundled assets would create a second, slower release channel for the same content and a class of version-skew bugs the team already eliminated (see the incident history documented at the top of `public/sw.js`).
- **Loading the remote site in a WebView** (`server.url`) reproduces TWA's topology with *worse* primitives: an app-owned WebView instead of the browser stack, manual cookie/session plumbing, manual permission wiring, and no Digital Asset Links trust relationship.

In short: Capacitor buys native-plugin breadth this app does not currently need, at the cost of the one thing the architecture is optimized for — a single web deploy that instantly updates every device.

### 5.4 Why fully native is *not* recommended [RECOMMENDATION, justified]

No audited feature requires native capabilities beyond what the browser stack + TWA delegation provides (§9 matrix). A rewrite would (a) duplicate a complex, production-hardened frontend, (b) split auth/session logic across stacks, (c) double every future change's cost, and (d) violate the engagement rule "do not recommend rebuilding the frontend without a demonstrated technical reason". There is no such reason in the evidence.

### 5.5 Conclusion

**Recommended: Trusted Web Activity generated by Bubblewrap.** It is the only option whose cost model matches the app's architecture: the store app is a thin, trusted shell over a continuously-deployed website, with the browser engine supplying runtime, storage, permissions, and updates.

---

## 6. Recommended architecture

### 6.1 Shape

A Bubblewrap-generated TWA project (proposed directory: `android/`, Appendix C) that:

- Loads `https://101drivers.com` fullscreen, verified via **Digital Asset Links** against the Play signing key fingerprint.
- Is signed with a managed **upload key**, released through **Play App Signing**.
- Declares `INTERNET` plus the minimal web-permission set matching features actually used (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `CAMERA`) — each justified in §9.2. [RECOMMENDATION; exact Bubblewrap manifest surface verified during Phase 2]
- Keeps `versionCode`/`versionName` in `android/twa-manifest.json`, bumped via `bubblewrap update` per release.
- Lives outside the web build pipeline; web deploys never require wrapper releases.

### 6.2 Relationship between the web app and the wrapper

| Concern | Owner |
|---|---|
| UI, routing, state, offline shell, updates | Web app (`dist/` at 101drivers.com) — unchanged |
| Sessions, tokens, API contract | Web app + backend — unchanged |
| Android identity (applicationId, icons, splash, versioning) | Wrapper (`android/`) |
| Link verification (`https://101drivers.com` → app) | `assetlinks.json` at the web root + Play signing fingerprint |
| Permission prompts (camera, location) | Browser stack inside the TWA, surfaced through wrapper-declared Android permissions |
| Store presence, data safety, listings | Play Console (administrative) |

### 6.3 Diagram 2 — Proposed PWA-to-Android architecture

```mermaid
flowchart TB
    subgraph ANDROID["Android device"]
        subgraph PLAYAPP["Play Store app - com.drivers101.app proposed applicationId"]
            BUBBLE["Bubblewrap-generated TWA wrapper<br/>~5 config files, upload-key signed<br/>Play App Signing re-signs for distribution"]
            DAL["Digital Asset Links verification<br/>101drivers.com statement ↔ signing fingerprint"]
        end
        subgraph RUNTIME["Browser runtime provided by Chrome on Android"]
            ENGINE["Render engine + network stack<br/>persistent storage partition owned by the app<br/>permissions: INTERNET, location, camera"]
            SWA["Existing service worker v5.3<br/>same caching + offline shell as web"]
            SITE["Existing SPA - unchanged code<br/>React 19 + TanStack Router/Query"]
        end
    end

    WEBEDGE["101drivers.com - nginx, static dist<br/>new: /.well-known/assetlinks.json"]
    API["api.101drivers.com - NestJS<br/>auth, payments, sockets - unchanged"]
    STORE["Google Play Console<br/>AAB, Data safety, listings, signing keys"]

    BUBBLE --> RUNTIME
    DAL -- "verifies ownership of" --> WEBEDGE
    ENGINE --> SITE
    SITE --> SWA
    SITE -- "https, cookies + Bearer" --> API
    SITE -- "loads shell + assets" --> WEBEDGE
    BUBBLE -- "AAB upload" --> STORE
    STORE -- "signs + distributes" --> PLAYAPP
```

### 6.4 What changes and what does not

- **Unchanged (web)**: all of `src/`, `public/sw.js`, `index.html`, backend, database, deploy pipeline. The optional manifest additions (F-01, F-06) are additive one-liners. `public/.well-known/assetlinks.json` is a new static file with no runtime effect on the site.
- **New (wrapper)**: `android/` project generated by Bubblewrap; upload keystore (kept **outside** the repo); store assets.
- **New (ops)**: one static JSON file reachable at `https://101drivers.com/.well-known/assetlinks.json`; two environment values (`VITE_PLAY_STORE_URL`, optionally `PUBLIC_APP_DOWNLOAD_URL`) only **after** the listing is live.
- **Unchanged (users)**: existing PWA-installed users and browser users are unaffected; the Play app and the installed PWA share the same URL, content, and sessions model.

### 6.5 Why this remains honest about TWA limits

The TWA does not grant: background execution, background location tracking while the screen is off, or web-push out of the box. The app uses none of these today [VERIFIED]. If push is ever needed, §9.3 documents the delegation path (native component addition — a controlled, additive wrapper change). This is documented as a known future cost, not a hidden one.

---
## 7. Android integration requirements

This section enumerates every component the TWA path requires, who produces it, and how it connects to the existing web app. Commands shown are the ones that **will eventually be executed** — none have been run (analysis-only engagement).

### 7.1 Component inventory

| # | Component | Produced by | Manual vs automatic | Notes |
|---|---|---|---|---|
| 1 | Bubblewrap CLI | `npm install -g @bubblewrap/cli` (on the developer machine, **not** in this repo) | Manual install | Node ≥ 10; offers to auto-download JDK/Android SDK on first run [VERIFIED doc] |
| 2 | Android project | `bubblewrap init --manifest https://101drivers.com/manifest.json` | Auto-generated; developer confirms values (applicationId, SDK versions, signing) | Generates the Gradle project + `twa-manifest.json`; validates the web manifest |
| 3 | Package / application ID | Developer decision at `init` | **Manual** | Must be unique on Play and permanent. Proposal: `com.drivers101.app` [RECOMMENDATION — final choice is an owner decision; do not pick a package that resolves to another developer's app] |
| 4 | App metadata (name, theme color) | From `public/manifest.json` | Auto, developer-confirmed | Name "101 Drivers", theme `#f8fafc` [VERIFIED manifest] |
| 5 | Launcher / adaptive icons | From manifest 512px maskable icon | Auto | Optional manual polish for the adaptive-icon foreground |
| 6 | Splash screen | Android 12+: system splash (icon on `background_color`); Android <12: Bubblewrap-generated splash from manifest | Auto | Verify visual result on device (Phase 6) |
| 7 | AndroidManifest.xml (wrapper) | Generated; edited only to add web-permission declarations | Mostly auto | Start with `INTERNET`; add `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `CAMERA` to back getUserMedia/geolocation prompts [RECOMMENDATION — confirm generated manifest surface during Phase 2; declare nothing unused] |
| 8 | Signing config | Upload key created by developer | **Manual, security-critical** | `keytool -genkeypair -v -keystore 101drivers-upload.keystore -alias 101drivers-upload -keyalg RSA -keysize 2048 -validity 10000`. Keystore + passwords stay **out of the repo** (gitignored path, e.g. `~/keystores/`), backed up securely |
| 9 | Play App Signing | Play Console enrollment | Manual (Console) + automatic (Google re-signs) | Required for new apps; the **signing** key fingerprint (not the upload key's) goes into assetlinks.json [VERIFIED policy] |
| 10 | Digital Asset Links | Generated by Bubblewrap after key setup (`bubblewrap init` prints the statement); file committed to web repo | Manual commit | `public/.well-known/assetlinks.json` → served at `https://101drivers.com/.well-known/assetlinks.json` with content-type `application/json`, no auth, no redirect [VERIFIED requirement] |
| 11 | SDK versions | Developer decision at `init` | Manual confirmation | **Target API 36 (Android 16)** — Play requirement since Aug 31, 2026 [VERIFIED, dated]. minSdk: accept Bubblewrap's current default unless device-support data says otherwise [UNVERIFIED exact default at generation time] |
| 12 | Build tooling | Bubblewrap + Gradle | Auto | `bubblewrap build` produces the AAB (`app-release-bundle.aab`) and a signed APK for side-load testing |
| 13 | versionCode / versionName | `android/twa-manifest.json` | Manual bump per release via `bubblewrap update` (which also re-syncs the manifest-driven config and can pull Play signing fingerprints) | Keep a release log |
| 14 | Deep-link intent filters | Generated from manifest `scope`/`start_url` | Auto | App Links to `https://101drivers.com` activate only after DAL verification passes |

### 7.2 Diagram 3 — Android application launch flow

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant L as Android Launcher
    participant TWA as TWA wrapper app
    participant CHROME as Chrome browser engine
    participant N as nginx - 101drivers.com
    participant A as api.101drivers.com

    U->>L: Tap "101 Drivers" icon
    L->>TWA: Start launch intent
    TWA->>CHROME: Launch Trusted Web Activity for https://101drivers.com/?source=pwa
    CHROME->>CHROME: Check cached Digital Asset Links verification for this app + origin
    CHROME->>N: GET index.html (splash shows until first paint)
    N-->>CHROME: SPA shell
    CHROME->>N: GET sw.js - register service worker
    CHROME->>A: Restore session - bearer token from storage and-or auth cookies
    A-->>CHROME: Session valid (or 401 triggers refresh flow)
    CHROME-->>TWA: Fullscreen page rendered - no browser UI
    TWA-->>U: App visible with system status bar + splash transition
    Note over CHROME,A: Subsequent navigation and API calls follow the exact web flows in section 8
```

### 7.3 Diagram 5 — Digital Asset Links verification flow

```mermaid
sequenceDiagram
    autonumber
    participant B as Chrome on Android
    participant W as https://101drivers.com/.well-known/assetlinks.json
    participant PM as Package Manager - app signature
    B->>W: Fetch statement on first TWA launch (and on re-verification)
    W-->>B: JSON: target Android package + sha256 fingerprint of SIGNING key
    B->>PM: Get sha256 fingerprint of the installed app (Play App Signing key)
    alt fingerprint matches statement
        B-->>B: Verification OK - render fullscreen TWA, enable App Links
    else no statement, wrong fingerprint, or fetch blocked
        B-->>B: Fallback - same content in a Custom Tab with address bar
    end
```

**Operational requirements for the statement file** [VERIFIED doc + RECOMMENDATION for placement]:
- Exactly two statements in practice: one for the Play **signing** key fingerprint (production), optionally one for the local **debug/upload** key fingerprint (development builds). Do **not** publish the debug statement to production in the long run.
- Must be reachable at `https://101drivers.com/.well-known/assetlinks.json` over HTTPS, HTTP 200, `application/json`, no redirects, not gated by auth or geo-fences.
- Placement proposal: commit as `public/.well-known/assetlinks.json` so Vite ships it inside `dist/` (verified pattern: everything in `public/` is copied verbatim to `dist/`). **Confirm with the ops owner that the production nginx serves `dist/` paths as-is with the correct content-type** — the nginx config is not in this repo [UNVERIFIED infra detail → Phase 4 validation step includes a `curl -I` check].

### 7.4 Explicit relationship to the web repository

The wrapper **consumes** the live site; it never embeds it. Consequences:

- Web deploys require **no** wrapper action (content updates flow through the browser engine).
- Wrapper releases are required only for: identity changes (icons/name), permission changes, SDK bumps, or version-code bumps for store operations.
- The web manifest remains the single source of truth for name/theme/icons; `bubblewrap update` re-syncs it.

---

## 8. Authentication and security assessment

### 8.1 Will the existing auth work inside the TWA? [RECOMMENDATION: yes — with the full chain documented]

| Mechanism (all VERIFIED in §2.5) | TWA compatibility | Basis |
|---|---|---|
| httpOnly cookies `accessToken`(15m)/`refreshToken`(30d), `SameSite=None; Secure; Domain=.101drivers.com` | Works | TWA uses Chrome's network stack; `101drivers.com → api.101drivers.com` is same-site (eTLD+1), so `SameSite=None` cookies attach exactly as they do in Chrome. Chrome's third-party-cookie phase-outs do not affect same-site parent-domain cookies |
| `Authorization: Bearer` from localStorage | Works | localStorage in the TWA's persistent storage partition |
| `x-refresh-token` header fallback | Works (and likely dormant) | Exists for Safari/ITP-class cookie blocking, which does not occur in TWA; harmless if unused |
| better-auth DB session + `101d.session_token` cookie + bearer plugin | Works | Same reasoning; `credentials: "include"` on `/api/better-auth` |
| Refresh rotation + 5 s cooldown + visibility refresh | Works | Pure web logic |
| Session-expired → role-aware redirect | Works | In-scope navigation stays fullscreen in the TWA |

**The one behavior to validate on-device**: cookie/session persistence across TWA relaunches. TWAs store web state in a persistent profile owned by the app (separate from the user's Chrome profile); the host app cannot read it [VERIFIED doc statement that the host has no access]. Phase 6 test T-04 makes this an explicit pass/fail gate. If a residual issue ever surfaced, the existing Bearer+header fallbacks already cover it — no architecture change would be required. [VERIFIED fallbacks / RECOMMENDATION conclusion]

### 8.2 Social OAuth flows [VERIFIED app behavior → RECOMMENDATION: compatible]

`SocialAuthButtons.tsx` → `authClient.signIn.social({ provider, callbackURL })` → browser navigates to the provider → provider redirects back to `https://101drivers.com/auth/social-callback` → session mirrored, hard-navigate to role landing. In a TWA, cross-origin navigations open in **Custom Tabs** and the return to an in-scope URL re-enters fullscreen TWA automatically; redirect URIs are registered against the web origin, which is unchanged. Google/Microsoft/Apple/Yahoo flows all follow this pattern. **Phase 6 test T-08** validates each provider on device. No re-registration of OAuth clients is expected. [RECOMMENDATION — verify Apple/Yahoo on device]

### 8.3 Payments [VERIFIED app behavior → RECOMMENDATION: compatible]

Stripe Elements + `confirmPayment` in-page; 3DS challenges that redirect use the `?redirect_status=` return path (`StripePaymentWrapper.tsx:78-90`). In TWA, off-origin redirects open in Custom Tabs and return to the in-scope URL. Play's Payments policy does **not** apply because the app sells a physical service (vehicle delivery), not digital goods (§10.5). Test T-09 covers a 3DS-triggering card end-to-end.

### 8.4 Security review (existing posture + TWA deltas)

**HTTPS enforcement** [VERIFIED]: production is HTTPS (Secure cookies enforced; `x-forwarded-proto` honored). TWA requires HTTPS — satisfied. No HTTP fallbacks found in the frontend code.

**Content Security Policy** [VERIFIED absence]: no CSP meta/headers in the repo. Existing exposure; unchanged by this migration. Recommend a **separate** hardening ticket after launch (nonce/hash-based, staged via `Content-Security-Policy-Report-Only`) — deliberately excluded here to keep the migration change-set minimal and because a wrong CSP would break Maps/Stripe/socket/inline boot scripts. [RECOMMENDATION / DEFER]

**Sensitive information exposure** [VERIFIED]: auth secrets live in backend env only; frontend holds publishable keys (Stripe publishable + Google Maps key — appropriate by design). The admin gate uses a signed httpOnly cookie plus a header mirror (`x-admin-gate-token`), stored in localStorage — pre-existing design, unchanged. The wrapper adds **no** new secret-handling code.

**Signing key security** [RECOMMENDATION, mandatory process]:
- Upload keystore never enters git (generate at `~/keystores/`, add `*.keystore` to a local ignore; consider CI secret injection later).
- Back up the upload key + passwords in the company password manager; loss requires Google's upload-key reset flow.
- The **signing** key is managed by Google Play App Signing — its SHA-256 fingerprint is read from Play Console (Setup → App signing) and is the only fingerprint that belongs in production `assetlinks.json`.

**External navigation** [VERIFIED app behavior]: `window.open`/anchors to `wa.me`, `tel:`, `sms:`, `maps.google.com`, Stripe Connect onboarding, calendar URLs open outside the TWA scope → Custom Tabs with visible browser UI. Acceptable, expected behavior; document it in the Play listing UX. Nothing navigates the *top level* to a non-scope origin except OAuth/3DS, which return.

**Deep-link security** [VERIFIED mechanism]: App Links verification via assetlinks.json binds `https://101drivers.com` to this app only; other apps cannot claim our links without the private signing key. The app itself adds no custom URL scheme (none exists in the web app) — no scheme-hijack surface.

**File and permission security** [RECOMMENDATION]: request only `INTERNET` + the permissions matching verified feature usage (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `CAMERA`). No storage/media/audio permissions needed: downloads use Chrome's download path; microphone is not used by the app (camera only — `LivePhotoCapture` video is not persisted as audio; getUserMedia video-only). [VERIFIED feature usage]

### 8.5 Diagram 4 — Authentication and API communication flow (TWA context)

```mermaid
sequenceDiagram
    autonumber
    participant SPA as SPA in TWA - Chrome engine
    participant LS as localStorage - persistent TWA profile
    participant API as api.101drivers.com - NestJS
    participant DB as PostgreSQL - Session table

    Note over SPA,LS: Cold start
    SPA->>LS: read accessToken / currentUser
    alt token present and valid
        SPA->>API: GET /api/... with Authorization Bearer
        API-->>SPA: 200 data
    else no token or 401
        SPA->>API: GET /api/auth/refresh-token (cookies + x-refresh-token fallback)
        API->>DB: validate + rotate refresh token
        API-->>SPA: new access token (cookies re-minted, SameSite=None Secure Domain=.101drivers.com)
        SPA->>LS: persist new tokens
    end
    Note over SPA,API: better-auth path - same shape via /api/better-auth session cookie + bearer plugin
    Note over SPA,API: Socket.IO - wss /tracking with legacy JWT in socket.auth.token
    Note over SPA,API: On session death - single-flight refresh converges to one role-aware redirect to sign-in
```

### 8.6 Known out-of-scope weaknesses discovered during this audit [VERIFIED — flagged, not fixed here]

To be explicit per the engagement rules ("do not change backend behavior"), the following pre-existing items are recorded for separate tickets; **none is a TWA blocker**:

1. `backend/entrypoint.sh` runs `prisma db push --accept-data-loss` at container boot — a data-loss-capable shortcut in the deploy path. (Also violates the project's own guardrails document on migrations.)
2. Socket.IO gateway CORS uses `origin: true` (reflects any origin) — wider than the REST CORS allowlist. Handshake is unauthenticated; per-message guards mitigate.
3. Swagger is mounted at the same path string as the REST global prefix (`/api`) and is not auth-gated.
4. No security headers (helmet/CSP/HSTS) anywhere in the backend.

These do not interact with the wrapper. They are listed because a security assessment that omits them would be incomplete.

---
## 9. Device functionality compatibility matrix

Categories, as required:

- **A.** Works today, supported by the browser/PWA as-is.
- **B.** Supported by TWA **with configuration** (wrapper manifest/permission or delegation component).
- **C.** Requires an Android native integration (code in the wrapper beyond generated config).
- **D.** Requires architectural changes (web and/or native), i.e., a product decision, not a packaging step.

### 9.1 Matrix — every feature verified against actual code

| Capability | Where used (verified) | Category | Detail |
|---|---|---|---|
| GPS one-shot (`getCurrentPosition`) | `useUserLocation.ts:23`; dealer/driver pickup flows | **A → B** | Works in browser; in TWA requires `ACCESS_FINE_LOCATION`/`ACCESS_COARSE_LOCATION` declared so the permission prompt can surface [B for wrapper config] |
| Continuous tracking (`watchPosition`) | `driver-active.tsx:454` (Kalman-lite filter → socket emit + HTTP ping) | **B** | Foreground works via same permission path. **Background/screen-off tracking is not provided by TWA** (category D if ever required — product decision; none today) |
| Camera via getUserMedia | `driver-proof-cam.tsx:72`, `LivePhotoCapture.tsx:175-179` (front/back, 1920×1080) | **B** | Requires `CAMERA` permission declared in the wrapper manifest so the Android prompt can appear; secure-context is satisfied. Exact permission-surfacing behavior validated in Phase 6 T-10 [UNVERIFIED nuance → test gate] |
| Camera via `<input capture>` | `driver-pickup-checklist.tsx:1437,1668`, `driver-active.tsx:1769,1922`, `driver-preferences.tsx:768` | **A** | Standard file-input capture; works in any Chrome context |
| File picker + multipart upload | `useFileUpload` (`dataQuery.ts:1087-1183`), support attachments, driver selfie, delivery evidence | **A** | FormData uploads work as-is; upload overlay + local SW notification unchanged |
| File download (`a[download]`, object URLs) | Admin CSVs, insurance reports, photo save, ICS | **A** | Chrome downloads inside TWA (Downloads notification via system) |
| WebSocket (Socket.IO, wss) | `socket.ts` → `/tracking`, JWT in `socket.auth.token` | **A** | Not intercepted by SW (cross-origin exclusion); identical to Chrome |
| Google Maps JS API | `@react-google-maps/api` across dashboards/tracking | **A** | Runtime `LoadScript` with `VITE_GOOGLE_MAPS_API_KEY` |
| Stripe Elements + 3DS redirect return | `StripePaymentWrapper.tsx` | **A** | In-page confirmation + `?redirect_status=` return; off-origin hops open Custom Tabs and return |
| External apps: `tel:`, `sms:`, `wa.me`, `mailto:` | `LiveTrackingWidget.tsx:410,421`, `PublicTrackPage.tsx:644,652`, `WhatsAppSupportButton.tsx:13` | **A** | Android resolves intents from the browser context; opens Dialer/SMS/WhatsApp |
| Social OAuth (Google/Microsoft/Apple/Yahoo) | `SocialAuthButtons.tsx` → `/auth/social-callback` | **B** | Works via Custom Tabs round-trip; validate each provider on device (T-08) |
| IndexedDB / localStorage persistence | `pickup-photo-store.ts` (IndexedDB), auth tokens (localStorage) | **A** | Persistent in TWA's own storage profile |
| Offline app shell | `sw.js` v5.3 network-first + cached shell | **A** | Same behavior as installed PWA |
| Background sync | `sw.js` `sync` listener is a log-only stub; no registration | **D** (if ever needed) | Not implemented by design; no current requirement |
| Push notifications (web push) | **Not used** — no `pushManager.subscribe()` anywhere; `push` handler unreachable | **C** (if enabled later) | Requires the TWA notification-delegation service (native component) + a web-push subscription flow in the web app — a controlled future project, explicitly not part of this migration [RECOMMENDATION: defer] |
| Local notifications (upload progress) | `uploadFeedback.tsx:147-169` via `registration.showNotification` | **B** | Local notifications from web in TWA ride the same delegation path as push; verify visual behavior in Phase 6 T-11; if it silently no-ops, the in-page overlay still communicates progress (graceful) [UNVERIFIED nuance → test gate] |
| Background tasks / execution | None in app | — | Nothing to migrate |
| File storage quotas | browser quotas apply (as in Chrome) | **A** | |

**Summary:** 11 capabilities are A (zero work), 3 are B (wrapper permission/config only: location, camera, OAuth-validation), 0 are C today, 2 are dormant (push, background sync) and stay deferred. The wrapper permission set follows exactly this: `INTERNET` + location ×2 + camera.

### 9.2 Permission justification (for the eventual Play declaration)

| Permission | Backs verified feature | Sensitive? |
|---|---|---|
| `INTERNET` | Everything | No |
| `ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION` | Driver live tracking, service-area validation, address convenience | Yes — must be reflected in Data safety |
| `CAMERA` | Driver proof-of-delivery camera, live photo capture, selfie onboarding | Yes — must be reflected in Data safety |

### 9.3 Future-feature notes (documented, not built)

- **Push**: when product needs it — (1) implement web-push subscription in the web app (standard), (2) add the delegation service component to the wrapper (small native change, re-release), (3) Play Console unchanged. Sequenced so the web app can ship the subscription code independently — it simply no-ops on platforms without delegation, exactly like today.
- **Background location**: would require a foreground service (native) + policy justification; **do not accept this scope casually** — Google heavily scrutinizes background-location apps. Not a current requirement.

---

## 10. Google Play technical requirements

Researched December 2026 against official sources (links + dates in §16). Requirements are split: **technical implementation** vs **Play Console administration**.

### 10.1 Technical implementation requirements [VERIFIED, dated]

| Requirement | Value for this app | Status |
|---|---|---|
| Target API level | **API 36 (Android 16)** — required for new apps and updates since **August 31, 2026** | Set at `bubblewrap init`; Bubblewrap supports explicit targetSdk [VERIFIED policy] |
| Minimum SDK | Bubblewrap default (prompted at `init`) — accept unless support data says otherwise | Confirm at init [UNVERIFIED exact default] |
| Distribution format | **Android App Bundle (.aab)** mandatory for new apps | `bubblewrap build` emits the AAB [VERIFIED tooling] |
| Signing | **Play App Signing** (Google holds signing key; developer holds upload key) | Phase 4 setup [VERIFIED policy] |
| 64-bit support | Applies to native code only | N/A — TWA contains no native libraries [VERIFIED by design] |
| 16 KB page sizes | Applies to native libraries | N/A — same reason |
| Package name | Unique, permanent `applicationId` (e.g., `com.drivers101.app`) | Owner decision at `init` |
| Versioning | `versionCode` (int, monotonic) + `versionName` in `twa-manifest.json` | Managed by `bubblewrap update` |
| Permissions | Only used ones: INTERNET, location ×2, CAMERA (§9.2) | Declared in wrapper manifest |
| Privacy policy | In-app + Console URL, non-PDF, public, non-geofenced; must name the entity; **account-deletion disclosure** | `https://101drivers.com/privacy` exists [VERIFIED route]; content review for the deletion clause required (§10.3) |
| Data safety form | Must declare everything collected off-device — including via the controlled web content: identity data, contact data, US driver identity data (SSN/license — sensitive), location, photos/evidence, payment metadata (Stripe as processor), diagnostics (client error log only if `VITE_CLIENT_LOG_URL` is enabled — currently local-only) | Fill from §9.2 + backend data model; **administration**, ~2–4 h [VERIFIED policy scope incl. webview/TWA-controlled content] |
| Content rating | IARC questionnaire (transportation services; no ads; no user-generated public content; no gambling) | Administration |
| Account deletion | **Policy gap found**: no deletion feature exists [VERIFIED absence]. Requires in-app deletion path + external web resource + Console URL field | Product task — **schedule before production submission** (§12 Phase 8) |
| Payments policy | Play Billing required only for digital goods/services. 101 Drivers sells **physical** delivery services via Stripe → **exempt** from Play Billing integration | No change needed [VERIFIED policy scope] |
| Minimum functionality / spam | App must provide a working, non-placeholder experience | Satisfied — full marketplace app, not a shell |
| Store listing assets | App name, short/full description, ≥2 phone screenshots, 1024×500 feature graphic, 512×512 icon (have), category (Business or Maps & Navigation), contact details | Administration; screenshots can be captured from the real app (Phase 8) |
| Closed testing (personal accounts created after Nov 13, 2023) | **≥12 testers opted in continuously for 14 days** before applying for production access | Plan the calendar: Phase 7–8 window [VERIFIED policy; older references to "20 testers" reflect the pre-2025 rule] |
| Developer account verification | Play Console identity verification (standard) | Administration, done at account level |

### 10.2 Technical vs administrative, summarized

- **Engineering does**: Bubblewrap project, signing keys, DAL file, permission declarations, versioning, on-device testing, AAB production.
- **Console/admin does**: account + identity verification, store listing, screenshots/graphic, Data safety, content rating, privacy-policy linkage, deletion-flow policy compliance, closed-test cohort management, release-track management, production rollout.

### 10.3 The account-deletion policy gap in detail [VERIFIED gap]

Play policy: "Apps that allow account creation must provide a readily discoverable option to initiate account deletion from within the app **and** outside of the app (e.g., a web resource), whose URL is entered in Play Console; deletion must remove user data, not merely freeze accounts."

Current state: users create accounts (dealer, driver, admin) and **no** deletion path exists anywhere in the repo (verified by repo-wide search; only a seed-cleanup script touches users).

Minimal compliant path (product team to size/approve — separate from this migration):
1. Web app: an account-deletion action per self-service role (dealer + driver; admin excluded) hitting a new backend endpoint that follows the existing transactional-wipe tooling patterns (`backend/scripts/wipe-transactional-data.*` exist for admin use).
2. Web resource: a public page documenting/starting deletion (can reuse the flow above) — its URL goes into the Console field.
3. Data safety + privacy policy updated to match.

This is the **only item in the entire plan that requires new product/backend work**, and it is policy-driven, not TWA-driven. It must not silently slip past Phase 8.

### 10.4 Web-wrapper-specific scrutiny [RECOMMENDATION]

Google accepts TWA apps that meet PWA quality criteria; rejections for wrappers typically come from: missing/pin-protected content (ours is public), non-functional shells (ours is full-featured), undisclosed data collection (§10.1 — fill honestly incl. driver SSN/location), and permission bloat (§9.2 — we declare only what is used). The DAL verification working on-device before submission is also a practical review-smoothness factor.

### 10.5 In-app purchase exemption note [VERIFIED policy scope, applied]

All payments in the app (delivery payments, tips, card saving) route through Stripe for a **real-world service**. Play's Payments policy mandates Play Billing for digital goods only. No Play Billing integration, no `com.android.vending` permission, no "financial features" declaration triggered. The Data safety form still discloses payment metadata collection (Stripe processor).

---
## 11. Testing strategy

Every test defines expected results and explicit failure conditions. Web regression (T-01) runs on desktop browser + real-device Chrome **before** any wrapper work; Android tests run against `bubblewrap install`-ed debug builds on ≥2 physical devices (one Android ≤13, one Android 14+ — splash/permission behaviors differ) plus, where marked, an emulator.

| # | Area | Method | Expected result | Failure condition |
|---|---|---|---|---|
| T-01 | PWA regression (pre-migration baseline) | Full role flows (dealer create→pay→track; driver pickup→evidence→complete; admin) in Chrome desktop + Android Chrome, web install | No behavioral change vs today; console free of new errors | Any flow broken after *any* change made by this plan |
| T-02 | Android installation | `adb install` debug APK / `bubblewrap run`; Play internal track later | App installs, correct launcher icon + name, no Play-Protect warning | Wrong icon/name; install failure |
| T-03 | Launch & fullscreen | Cold + warm launch | Splash → fullscreen content, **no address bar**, status bar theme matches `#f8fafc`, portrait lock holds | Address bar visible ⇒ DAL verification failed (check §7.3 flow); wrong theme; landscape possible |
| T-04 | Auth persistence (THE critical test) | Sign in → kill app → relaunch; also sign in → airplane mode → relaunch; better-auth social session variant | Session restored without re-login; APIs return 200 | Forced re-login on every relaunch; 401 storms |
| T-05 | API connectivity | All role dashboards load; slow-3G throttling profile | fetchWithTimeout + retries behave as web; no stuck spinners > 30 s | Timeouts surfacing as errors instead of retry-then-error |
| T-06 | Network interruption | Toggle airplane mode mid-session; restore | Existing offline/error cards + resume-sync burst on reconnect; socket auto-reconnects | White screen; stale "loading" forever; no recovery without app restart |
| T-07 | Offline behavior | Launch offline after one online session | Cached shell renders; data screens show their offline states | Blank screen (⇒ SW not active in TWA — investigate registration) |
| T-08 | Social OAuth per provider | Google, Microsoft, Apple, Yahoo | Custom Tab opens → consent → returns fullscreen to role landing, session active | Redirect loop; stuck in Custom Tab; provider error |
| T-09 | Payments incl. 3DS | Pay a delivery with a test card that triggers 3DS; save card; tip | 3DS challenge opens + returns with `?redirect_status=succeeded`; payment recorded; card saved | 3DS loop; lost return navigation; webhook/payment mismatch |
| T-10 | Location permissions | Driver active-tracking session; first-run prompt flow | Android permission dialog appears; grant → `watchPosition` stream flows to `/tracking` (verify via dealer live-track page); deny → graceful degradation | No prompt (⇒ wrapper missing location permission declaration); crash on denial |
| T-11 | Camera permissions + capture | Driver proof-of-delivery live capture; pickup checklist capture inputs; onboarding selfie | Camera prompt appears; capture works front+back; compressed upload succeeds; upload notification (if delegation active) doesn't misbehave | No prompt (⇒ missing CAMERA declaration); black preview; upload failure |
| T-12 | File uploads/downloads | Support attachment; CSV exports; ICS calendar; photo save | Same behavior as web Chrome; downloads land in Download manager | Broken MIME/extension; silent failures |
| T-13 | Deep links + App Links | `adb shell am start -a android.intent.action.VIEW -d "https://101drivers.com/driver/dashboard"` | Opens **in-app fullscreen**, correct route | Opens in browser or Custom Tab (⇒ assetlinks/fingerprint mismatch) |
| T-14 | Back-button navigation | Hardware back across nested routes → exit | TanStack history pops correctly; back on root minimizes app (no accidental exit mid-flow) | App closes on first back; broken history stacks |
| T-15 | App lifecycle | Background app 10 min → resume; incoming call during upload; rotation locked portrait | resume-sync refreshes data; upload resumes/overlays correctly; no crash | Stale data on resume; lost upload state |
| T-16 | Device compatibility | ≥2 physical devices (low-end Android ≤13, current Android 14/15/16) + emulator | UI, safe-areas, bottom nav, drawers render correctly at common densities | Layout breakage on notch/safe-area; bottom-nav overlap |
| T-17 | Performance | Cold-start time, interaction latency vs Chrome-web baseline | Comparable (same engine); no wrapper-added delay > ~100 ms | Splash hangs; slow first paint (check DAL fetch blocking) |
| T-18 | Security / release-signing validation | `keytool -list -v` upload key; Play Console signing fingerprint ↔ `assetlinks.json`; `bubblewrap build` signed AAB verification | Fingerprints match exactly; AAB signed by upload key; no keystore in repo | Fingerprint mismatch (TWA → Custom Tab fallback in review); keystore committed (⇒ rotate immediately) |

**Exit criteria:** T-01…T-05, T-13, T-18 mandatory green before any store submission; T-04 and T-13 are the two that most often reveal real TWA issues.

---

## 12. Detailed implementation roadmap

Dependency-aware, phased, with every task classified **[MANDATORY]** or **[OPTIONAL]**. Rollback notes: because the web repo changes are minimal and additive, "rollback" at every phase = revert the single commit/asset (or delete the wrapper directory); production web behavior is never altered by this plan except the two clearly-optional manifest fields and the post-launch env values.

### Phase 0 — Existing application audit [MANDATORY — completed by this document]
- **Objective:** Establish verified ground truth. **Status: done** (this file).
- **Validation:** every claim in §2–§4 traces to a file or official doc.
- **Risk:** none (read-only).

### Phase 1 — PWA readiness and necessary fixes [MANDATORY core + OPTIONAL extras]
- **Objective:** Land the minimal web-side changes with zero behavioral risk.
- **Tasks:**
  1. [OPTIONAL F-01] Add `"id": "/"` to `public/manifest.json` (one line, additive).
  2. [OPTIONAL F-06] Add mobile screenshots to the manifest (defer until store art exists).
  3. [MANDATORY policy-prep] Open the account-deletion product ticket (§10.3) — design, not code, in this phase.
  4. [MANDATORY process] Confirm with ops: (a) the `VITE_API_URL` production value is `https://api.101drivers.com`; (b) nginx can serve `/.well-known/assetlinks.json` from the static root with `application/json`; (c) where the production nginx config lives (it is not in this repo).
- **Why:** manifest `id` future-proofs installed identity; ops confirmations unblock Phase 4 without surprises.
- **Files:** `public/manifest.json` (optional); no code files.
- **Commands:** `npm run build` + deploy per existing pipeline (unaffected).
- **Validation:** Lighthouse PWA installability still passes on production; site behavior unchanged.
- **Risks:** none beyond a bad JSON typo — validated by build + Lighthouse.
- **Rollback:** revert the one-line commit.

### Phase 2 — Android packaging architecture setup [MANDATORY]
- **Objective:** Tooling + decisions locked before generation.
- **Tasks:**
  1. Install Bubblewrap on a developer machine (`npm install -g @bubblewrap/cli`); let it provision JDK/Android SDK [MANDATORY].
  2. Decide `applicationId` (proposal `com.drivers101.app`) and min/target SDK (**target 36**) [MANDATORY].
  3. Generate upload keystore **outside** the repo; record fingerprint; store backup in the company password manager [MANDATORY].
  4. Sketch the `android/` directory placement + `.gitignore` strategy (keystore never committed; wrapper project committed per Appendix C) [MANDATORY].
- **Files created:** none in repo yet; local tooling only.
- **Dependencies:** Phase 0 complete; owner sign-off on package ID.
- **Validation:** `bubblewrap --version` runs; keystore fingerprint recorded.
- **Risks:** key hygiene (mitigated by out-of-repo generation + backup discipline).

### Phase 3 — Android wrapper generation [MANDATORY]
- **Objective:** A running, verifiable TWA on a device.
- **Tasks:**
  1. `bubblewrap init --manifest https://101drivers.com/manifest.json` — confirm applicationId, SDKs, signing; review generated `twa-manifest.json` (name/theme/icons from our manifest; shortcuts carried) [MANDATORY].
  2. Add web-permission declarations (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `CAMERA`) to the generated manifest; nothing else [MANDATORY].
  3. `bubblewrap build` → install debug build (`bubblewrap run`) [MANDATORY].
  4. Run T-02, T-03, T-14 on device. Expect **Custom-Tab fallback** at this point — DAL is not published yet; fullscreen without address bar proves DAL, so defer that judgement to Phase 5 [MANDATORY].
- **Files created:** `android/` (generated; commit per Appendix C; keystore excluded).
- **Commands:** as above; `npm run build` + deploy only if the optional manifest change from Phase 1 hasn't shipped yet.
- **Validation:** app launches, renders the real site, session restores (T-04 first pass).
- **Risks:** generated-manifest drift — re-run `init` review after any `bubblewrap update`.
- **Rollback:** delete `android/`.

### Phase 4 — Signing and Digital Asset Links [MANDATORY]
- **Objective:** Fullscreen verified TWA + App Links.
- **Tasks:**
  1. Enroll Play App Signing in Play Console for the app entry; obtain the **signing-key SHA-256 fingerprint** [MANDATORY].
  2. Produce `assetlinks.json` (Bubblewrap output; signing-key statement production + debug statement only while testing) [MANDATORY].
  3. Commit `public/.well-known/assetlinks.json` to the web repo; deploy; verify with `curl -I https://101drivers.com/.well-known/assetlinks.json` (200, `application/json`, no redirect) [MANDATORY].
  4. Re-run T-03 + T-13 — fullscreen + App Links must now pass [MANDATORY].
- **Files:** new `public/.well-known/assetlinks.json`; wrapper fingerprints config.
- **Dependencies:** Phase 3 build; Play Console app created.
- **Risks:** wrong fingerprint (the classic TWA failure — use the *signing* key, not upload key); caching/CDN interference on the JSON (bypass cache for that path if needed).
- **Rollback:** remove the file (site unaffected); app falls back to Custom Tab.

### Phase 5 — Device integration [MANDATORY config / OPTIONAL native]
- **Objective:** Feature parity proven on device.
- **Tasks:**
  1. Permission prompts validated (T-10, T-11); adjust wrapper manifest only if a gap appears [MANDATORY].
  2. Upload/download, socket, maps, Stripe, OAuth validations (T-08/T-09/T-12) [MANDATORY].
  3. [OPTIONAL — only if product demands] Push delegation component (native wrapper change + future web subscription project). Default: **defer**; document decision.
- **Dependencies:** Phase 4 verified.
- **Risks:** none to web; wrapper-only iteration.

### Phase 6 — Android testing [MANDATORY]
- **Objective:** Full §11 matrix green on the release-signed build.
- **Tasks:** Execute T-01…T-18 on the signed AAB-derived build (install via internal testing track or `bundletool`); capture evidence (screens + logs) for the release checklist.
- **Dependencies:** Phase 5.
- **Risks:** findings here are fix-forward; web regression (T-01) re-run last to prove the web repo never changed behavior.

### Phase 7 — Production build [MANDATORY]
- **Objective:** Release artifacts + store asset production.
- **Tasks:**
  1. Bump `versionCode`/`versionName` (`bubblewrap update`); rebuild AAB (`bubblewrap build`) [MANDATORY].
  2. Re-verify signing chain + fingerprints (T-18) [MANDATORY].
  3. Produce store listing assets (screenshots from the real app, feature graphic, descriptions) [MANDATORY — administrative].
- **Dependencies:** Phase 6 green.
- **Risks:** versionCode hygiene (never reuse/decrease).

### Phase 8 — Google Play release preparation [MANDATORY administration + the one product item]
- **Objective:** Compliant listing and a controlled rollout.
- **Tasks:**
  1. Complete Play Console forms: Data safety (per §9.2 + §10.1), content rating, ads declaration, privacy-policy URL (`https://101drivers.com/privacy` — first add the account-deletion clause), contact details [MANDATORY].
  2. **Account-deletion flow shipped** (the §10.3 product ticket): in-app deletion + external web resource + Console URL field [MANDATORY — policy gate].
  3. Closed testing: ≥12 testers opted in continuously for 14 days (personal accounts created after Nov 13, 2023); organization accounts exempt — confirm account type first [MANDATORY if personal].
  4. Submit for review; staged production rollout after approval [MANDATORY].
  5. [OPTIONAL, post-approval] Set `VITE_PLAY_STORE_URL` (+ backend `PUBLIC_APP_DOWNLOAD_URL`) and redeploy so the existing `/download` page and signup gates point to the listing.
- **Dependencies:** Phase 7 artifacts; product ticket completion.
- **Risks:** review friction on Data safety accuracy (mitigate by declaring SSN/location/camera collection explicitly); closed-test calendar time.

### 12.1 Diagram 7 — Implementation dependency graph

```mermaid
flowchart TB
    P0["Phase 0 - audit<br/>completed by this document"]
    P1["Phase 1 - web repo prep<br/>optional manifest id, ops confirmations"]
    P2["Phase 2 - tooling + decisions<br/>bubblewrap, packageId, upload key"]
    P3["Phase 3 - wrapper generated<br/>android project, permissions, debug build"]
    P4["Phase 4 - signing + assetlinks<br/>Play App Signing, DAL published, fullscreen verified"]
    P5["Phase 5 - device integration<br/>permissions, OAuth, payments validated"]
    P6["Phase 6 - full test matrix<br/>T-01 to T-18"]
    P7["Phase 7 - production build<br/>version bump, AAB, listing assets"]
    P8["Phase 8 - Play release<br/>data safety, closed test 12x14d, review, rollout"]
    DELE["Account deletion product ticket<br/>in-app + web resource"]
    PUSH["OPTIONAL future: push delegation<br/>deferred by default"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8
    P1 -. "confirm API origin + nginx serving" .-> P4
    P2 -. "key fingerprint" .-> P4
    DELE --> P8
    P5 -. deferred decision .-> PUSH
    P3 -. "debug fingerprint" .-> P4
```

### 12.2 Diagram 9 — Comprehensive implementation roadmap (phases → deployment)

```mermaid
flowchart LR
    subgraph WEB["Web repository - minimal touch"]
        W1["manifest.json<br/>optional id + screenshots"]
        W2[".well-known/assetlinks.json<br/>new static file"]
        W3["deploy pipeline<br/>unchanged throughout"]
    end
    subgraph WRAP["Android wrapper - new isolated directory"]
        R1["bubblewrap init"]
        R2["permissions + twa-manifest config"]
        R3["bubblewrap build - debug"]
        R4["release AAB - versioned"]
    end
    subgraph STORE["Google Play"]
        S1["Play Console app entry + Play App Signing"]
        S2["Data safety, rating, listing, privacy policy"]
        S3["Closed testing 12 testers x 14 days"]
        S4["Review -> staged production rollout"]
    end
    PROD["101 Drivers on Google Play<br/>same web app, fullscreen, verified"]
    DEF["Deferred: web push delegation<br/>background location - documented, not built"]

    W1 --> R1
    R1 --> R2 --> R3 --> R4
    W2 --> S1
    R4 --> S1
    S1 --> S2 --> S3 --> S4 --> PROD
    W3 -. "keeps serving the app during every step" .-> PROD
    PROD -. future .-> DEF
```

---
## 13. File-level change plan

### 13.1 Existing files that need changes [VERIFIED paths — complete list]

| File | Change | Mandatory? | Reason | Risk |
|---|---|---|---|---|
| `public/manifest.json` | Add `"id": "/"`; optionally add `screenshots` | Optional (recommended) | Stable installed identity; richer install UI | None (additive) |
| `public/.well-known/assetlinks.json` | **New file** (after signing exists) | Mandatory for TWA verification | Digital Asset Links for the Play signing fingerprint | None to site runtime; static JSON |
| Deploy env (not in repo): `VITE_PLAY_STORE_URL`, backend `PUBLIC_APP_DOWNLOAD_URL` | Set to the live listing URL | Optional, post-approval | Existing `/download` route + signup-gate `storeUrl` reference them | None |

That is the entire web-side change set. Nothing in `src/`, `backend/`, or the deploy pipeline changes.

### 13.2 Files that should remain untouched [VERIFIED paths — protective list]

| File / area | Why it stays untouched |
|---|---|
| `public/sw.js` | Purpose-built per-deploy cache versioning; TWA-compatible as-is; documented incident history makes any edit high-risk |
| `vite.config.ts` (esp. `serviceWorkerBuildStamp`) | Feeds SW versioning; wrapper never touches the build |
| `index.html` | All tags/scripts (iOS PWA, watchdogs, SW registration) verified correct for TWA |
| `src/lib/tanstack/dataQuery.ts` | Auth/refresh/session logic; TWA needs no change |
| `src/lib/betterAuth/auth-client.ts`, `ba-session.ts` | Session plumbing unchanged |
| `src/lib/socket.ts` | Connection config unchanged |
| `src/components/pwa/PWAInstallPrompt.tsx` | Correctly self-hides in TWA (standalone detection) |
| `src/routes/**` (all guards/routes) | Routing and role guards unchanged |
| `backend/**` (entire) | No backend change required for TWA; §8.6 items are separate tickets |
| `backend/entrypoint.sh`, docker-compose files | Deploy behavior unchanged (flagged separately in §15) |
| `scripts/gen_splash.py`-related iOS splash assets | Android does not use them; leave intact |
| `public/manifest.json` core properties (`icons`, `start_url`, `display`, `orientation`, `theme_color`, `shortcuts`, `related_applications`) | Consumed verbatim by Bubblewrap; changes ripple into the wrapper identity |

### 13.3 Proposed Android wrapper directory structure [RECOMMENDATION]

```
android/                      ← Bubblewrap project (committed, minus keystores)
├── twa-manifest.json         ← single source of wrapper truth (appId, SDKs, versions, fingerprints)
├── app/
│   └── src/main/
│       ├── AndroidManifest.xml   ← generated + our 3 permission declarations
│       └── assets/…              ← generated (splash, icons)
├── build outputs → .gitignore'd (aab/apk artifacts)
└── README.md                 ← release procedure: bump version → build → upload → deploy notes
```

- Keystore: **outside the repo** (`~/keystores/101drivers-upload.keystore`), path + backup recorded in the team password manager. Never committed, never copied into `android/`.
- `bubblewrap update` is the only sanctioned way to change `twa-manifest.json`-driven config (keeps Gradle glue in sync).

---

## 14. Build and release process

### 14.1 Standard release loop (steady state)

1. Web changes deploy exactly as today (nginx swap of `dist/`) — no wrapper involvement.
2. Wrapper release **only when wrapper identity/config changes**: edit via `bubblewrap update` → bump versionCode → `bubblewrap build` → upload AAB to the Play internal track → promote through testing tracks → production staged rollout.
3. `assetlinks.json` changes only when signing identity changes (practically: once, plus debug-entry cleanup).

### 14.2 Diagram 6 — Android build and signing pipeline

```mermaid
flowchart TB
    M["public/manifest.json<br/>web manifest - source of truth"]
    BW["bubblewrap update<br/>re-syncs wrapper config + version bump"]
    TW["android/twa-manifest.json<br/>appId, SDK 36, versionCode, fingerprints"]
    KS[("Upload keystore<br/>outside repo, backed up")]
    BUILD["bubblewrap build<br/>Gradle assemble + bundle"]
    AAB["app-release-bundle.aab<br/>signed with upload key"]
    APK["app-release-signed.apk<br/>local device testing"]
    PLAY["Play Console - upload AAB"]
    PAS["Google Play App Signing<br/>re-signs with the managed signing key"]
    DAL["assetlinks.json<br/>contains signing-key sha256 fingerprint"]
    USERS["Users install from Play"]

    M --> BW --> TW
    TW --> BUILD
    KS --> BUILD
    BUILD --> AAB
    BUILD --> APK
    AAB --> PLAY --> PAS --> USERS
    PAS -. "fingerprint must match" .-> DAL
    DAL --> USERS
```

### 14.3 Diagram 8 — Testing and production release pipeline

```mermaid
flowchart LR
    DEV["Debug build<br/>bubblewrap run"]
    T1["Device tests T-02..T-17<br/>2 physical devices + emulator"]
    SIG["Release build + signing check T-18"]
    T2["Full matrix T-01..T-18 on signed build"]
    INT["Play internal testing track"]
    CLOSED["Closed testing track<br/>12 testers, 14 consecutive days"]
    SUB["Submit for review<br/>Data safety + rating + listing complete"]
    PROD["Staged production rollout"]
    WEB["Web deploys continue independently<br/>content updates reach the app instantly"]

    DEV --> T1 --> SIG --> T2 --> INT --> CLOSED --> SUB --> PROD
    WEB -. "always on" .-> T1
    WEB -. "always on" .-> PROD
```

### 14.4 Versioning rules [RECOMMENDATION]

- `versionCode`: monotonically increasing integer; bump on every store upload, never reuse.
- `versionName`: human-readable, align with web release tags (e.g., `1.0.0` at launch).
- Keep a one-line release log in `android/README.md` (version, date, change, who).

---

## 15. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation | Rollback |
|---|---|---|---|---|---|
| R-01 | DAL fingerprint mismatch (wrong key used — e.g., upload vs signing fingerprint) | Medium | TWA falls back to Custom Tab (address bar) — review friction | Read fingerprint from Play Console signing page; T-03/T-13 gates before submission | Remove/fix `assetlinks.json`; app still works as Custom Tab |
| R-02 | Upload keystore loss | Low | High (reset flow via Google, downtime) | Out-of-repo storage, password-manager backup, two custodians | Google upload-key reset process |
| R-03 | Cookie/session persistence behaves unexpectedly in TWA profile | Low (architecture says fine) | Sign-in friction | T-04 gate on device; existing Bearer + header fallbacks already cover the failure mode | None needed (web behavior unchanged) |
| R-04 | Camera/location permission prompt suppressed (wrapper manifest gap) | Medium | Feature degraded for drivers (core flows) | Phase 5 T-10/T-11 gates; declarations pre-added | Fix manifest, re-release |
| R-05 | Data safety declared inaccurately (esp. SSN/location/camera) | Medium | Review rejection / policy strike | Fill from §9.2 + backend data model with the product owner; err toward disclosure | Update form (no code impact) |
| R-06 | Closed-testing requirement misunderstood (account type) | Medium | 2-week schedule slip | Verify account type first; organization accounts exempt; start cohort early | n/a (calendar) |
| R-07 | Account-deletion policy gap slips to review time | Medium | Review rejection | Tracked as a **Phase 8 mandatory gate** in §12; design starts in Phase 1 | Ship the minimal compliant flow |
| R-08 | `assetlinks.json` blocked/mistyped by nginx (redirect, HTML fallback, wrong content-type) | Medium | Verification fails silently | Phase 4 `curl -I` validation step; bypass cache for that path | Remove file (site unaffected) |
| R-09 | Swagger `/api` collision + ungated socket CORS (pre-existing, §8.6) | — | Security posture | **Separate tickets**, not bundled into migration | n/a |
| R-10 | `prisma db push --accept-data-loss` in deploy entrypoint (pre-existing) | — | Data-loss capability in prod deploys | **Separate ticket**; unchanged by this plan | n/a |
| R-11 | VersionCode hygiene errors during rushed updates | Low | Store upload rejection | Release log in `android/README.md`; bump scripted into the loop | Fix next release |
| R-12 | Review flags "minimum functionality" for wrapper | Low | Delay | App is a full marketplace; DAL verified; public content; listing documents parity with web | n/a |
| R-13 | Team builds the wrapper as a forked WebView (scope creep toward Capacitor patterns) | Low | Maintains two deploy stories | This document is the contract: wrapper is Bubblewrap-only; §5 justifications | Delete `android/`, restart from Phase 2 |

---

## 16. Official documentation references

Time-sensitive items include their effective dates as documented at retrieval (December 2026).

1. Target API level requirements — *new apps and updates must target Android 16 (API 36) from August 31, 2026*: https://support.google.com/googleplay/android-developer/answer/11926878 and https://developer.android.com/google/play/requirements/target-sdk
2. Trusted Web Activity overview (protocol, Digital Asset Links, host-app isolation): https://developer.android.com/develop/ui/views/layout/webapps/trusted-web-activities and https://developer.chrome.com/docs/android/trusted-web-activity
3. TWA quick start with Bubblewrap (`init`/`build`/`run`, assetlinks output, SDK provisioning): https://developer.android.com/develop/ui/views/layout/webapps/guide-trusted-web-activities-version2
4. Web app manifest reference (id, icons, maskable, display, orientation): https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest and https://developer.chrome.com/docs/lighthouse/pwa (installability criteria)
5. Digital Asset Links statement format + verification: https://developers.google.com/digital-asset-links/v1/getting-started
6. Play App Signing (upload key vs signing key): https://support.google.com/googleplay/android-developer/answer/9842756
7. Android App Bundle requirement: https://developer.android.com/guide/app-bundle
8. Data safety form requirements (incl. controlled-web/WebView collection scope): https://support.google.com/googleplay/android-developer/answer/10787469
9. User Data policy — privacy policy + **account deletion** requirements: https://support.google.com/googleplay/android-developer/answer/10144311
10. Closed testing requirement for new personal developer accounts — **≥12 testers opted in continuously for 14 days before production access**: https://support.google.com/googleplay/android-developer/answer/14151465
11. Play Payments policy scope (digital vs physical goods — basis for the Stripe exemption): https://support.google.com/googleplay/android-developer/answer/1153481
12. Permissions declaration: https://developer.android.com/training/permissions/declaring
13. android-browser-helper (TWA host library; future notification delegation reference): https://github.com/GoogleChrome/android-browser-helper

---

## Appendix A — Exact existing files that need changes

1. `public/manifest.json` — optional one-line `"id"` (+ optional screenshots later).
2. `public/.well-known/assetlinks.json` — **new** static file (Phase 4).
3. Deploy-time env values `VITE_PLAY_STORE_URL` / `PUBLIC_APP_DOWNLOAD_URL` — optional, post-approval.

**No other existing file changes.**

## Appendix B — Files that should remain untouched

Complete protective list in §13.2. Summary: `public/sw.js`, `index.html`, `vite.config.ts`, all of `src/**`, all of `backend/**`, docker/deploy files, iOS splash assets. The service worker and auth layer are the two most battle-tested parts of this codebase; the TWA requires zero modifications to either.

## Appendix C — Proposed Android wrapper directory structure

See §13.3 (committed `android/` Bubblewrap project; keystores outside the repo; release README).

## Appendix D — Implementation dependency graph

Rendered in §12.1 (Diagram 7). Critical path: Phase 0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8, with the account-deletion product ticket converging on Phase 8 and the deferred push decision hanging off Phase 5.

## Appendix E — Developer execution checklist

- [ ] Phase 0: Read this document; verify any claim against the repo before relying on it.
- [ ] Phase 1: (Optional) add manifest `id`; confirm with ops: `VITE_API_URL` production value, nginx `assetlinks` serving + content-type, nginx config location; open account-deletion ticket.
- [ ] Phase 2: Install Bubblewrap; decide `applicationId` + SDK versions (target 36); generate upload keystore **outside** repo; record + back up fingerprint.
- [ ] Phase 3: `bubblewrap init` (review every prompt); add location×2 + CAMERA permissions; `bubblewrap build`; T-02/T-03/T-14 first pass (Custom-Tab fallback expected until Phase 4).
- [ ] Phase 4: Play Console app entry + Play App Signing; obtain **signing** fingerprint; generate + commit `public/.well-known/assetlinks.json`; `curl -I` validation; T-03/T-13 fullscreen + App Links pass.
- [ ] Phase 5: T-08..T-12 (OAuth, payments, location, camera, files); decide/defer push delegation explicitly.
- [ ] Phase 6: Full §11 matrix on signed build; archive evidence; re-run T-01 web regression last.
- [ ] Phase 7: `bubblewrap update` version bump; final AAB; T-18 signing validation; produce store assets.
- [ ] Phase 8: Data safety + rating + listing + privacy-policy deletion clause; **account-deletion flow live**; closed testing (12 × 14 days if personal account); submit; staged rollout; then optionally set store-URL env values.
- [ ] Standing rules: never touch Appendix B files for this project; never commit keystores; every wrapper release = version bump + release-log line; web deploys continue independently forever.

---

*End of report — analysis only; nothing described above has been implemented. Execution requires the phase-by-phase approvals defined in §12.*
