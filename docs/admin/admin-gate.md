# Admin gate — the shared-secret door in front of the admin UI

A UI-privacy layer in front of `/admin*` and `/auth/admin-signin`. It is
NOT authentication — admin data stays behind JWT + AdminGuard. The door
only decides who may see the admin screens at all.

## How it works

- **Access key** = `HMAC-SHA256(ADMIN_GATE_SECRET || JWT_SECRET, "admin-gate-key:YYYY-MM")`,
  first 32 hex chars. It **rotates by itself at every month rollover** —
  no cron, no DB rows. The current **and** previous month keys are
  accepted, so a link shared on the 31st still works on the 1st.
- **Unlock** — `POST /api/admin-gate/unlock { key }`: sets a signed,
  httpOnly `admin_gate` cookie (30 days, host-only) + a JS-readable
  `admin_gate_ok` mirror, and returns the same signed value as
  `gateToken` for browsers that refuse the cookie.
- **Status** — `GET /api/admin-gate/status` (cookie **or**
  `x-admin-gate-token` header): 200 = door open, 401 = locked. The SPA
  probes it before any admin screen renders and bounces locked visitors
  to the landing page.

## Self-renewing door (sliding renewal)

`GET /status` doubles as the renewal point: a **valid but aging**
credential (under 15 days left) is silently replaced with a fresh 30-day
cookie — plus a fresh `gateToken` in the response body, which the SPA
stores in localStorage. **An admin who visits the admin area at least
every two weeks never re-enters a key in the same browser.** The key is
needed once per browser; after that, just visiting keeps the door open.
The 30-day cap still bounds a stolen credential.

## Ops runbook

```bash
# print the current / next / previous keys from the SERVER's secret
cd backend && npm run admin-gate:key

# share (note: the key link targets an admin page, not the login form):
#   https://101drivers.com/admin-dashboard?key=<CURRENT_KEY>
```

- The key the server accepts is derived from the server's **current**
  `ADMIN_GATE_SECRET` (fallback `JWT_SECRET`). If a previously working
  link starts answering `401 Invalid access key`, the secret changed on
  the server (kill-switch property) or the key predates the two-month
  acceptance window — re-run `npm run admin-gate:key` on the server and
  share the freshly printed link.
- **Kill switch**: change `ADMIN_GATE_SECRET` in the server env — every
  key and every cookie dies instantly.
- Code: `backend/src/admin-gate/` (server), `src/lib/adminGate.ts`
  (client), key printer `backend/scripts/admin-gate-key.ts`.
