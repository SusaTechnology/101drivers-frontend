// Admin gate — month-key derivation, signed-cookie validity, and the
// sliding renewal that lets admins keep the door open without ever
// re-entering a key (as long as they visit at least every two weeks).

import { createHmac } from "crypto";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import request from "supertest";

import { AdminGateController } from "./admin-gate.controller";
import {
  ADMIN_GATE_COOKIE,
  ADMIN_GATE_MIRROR_COOKIE,
  AdminGateService,
} from "./admin-gate.service";

const SECRET = "spec-gate-secret";
const DAY_MS = 24 * 60 * 60 * 1000;

const stampOf = (d: Date): string =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/** A signed cookie value with the given remaining life. */
const cookieWithLife = (msLeft: number, secret = SECRET): string => {
  const expiry = Date.now() + msLeft;
  const signature = createHmac("sha256", secret)
    .update(`admin-gate-cookie:${expiry}`)
    .digest("hex");
  return `${expiry}.${signature}`;
};

describe("AdminGateService", () => {
  const service = new AdminGateService();

  beforeAll(() => {
    process.env.ADMIN_GATE_SECRET = SECRET;
  });

  it("derives a deterministic 32-hex key per month", () => {
    const december = service.monthKey("2026-12");
    expect(december).toMatch(/^[0-9a-f]{32}$/);
    expect(service.monthKey("2026-12")).toBe(december);
    expect(service.monthKey("2026-11")).not.toBe(december);
  });

  it("accepts current + previous month keys (rollover grace), nothing older", () => {
    const now = new Date();
    expect(service.isValidAccessKey(service.monthKey())).toBe(true);
    expect(
      service.isValidAccessKey(
        service.monthKey(stampOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))))
      )
    ).toBe(true);
    expect(
      service.isValidAccessKey(
        service.monthKey(stampOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1))))
      )
    ).toBe(false);
    expect(service.isValidAccessKey(`${service.monthKey()}x`)).toBe(false);
    expect(service.isValidAccessKey("deadbeef")).toBe(false);
    expect(service.isValidAccessKey(undefined)).toBe(false);
  });

  it("issues a fresh cookie that validates and does NOT need renewal", () => {
    const { value } = service.issueCookie();
    expect(service.isCookieValid(value)).toBe(true);
    expect(service.cookieNeedsRenewal(value)).toBe(false);
  });

  it("rejects tampered, expired and over-cap cookie values", () => {
    const { value } = service.issueCookie();
    const [expiry, signature] = value.split(".");
    expect(service.isCookieValid(`${expiry}.deadbeef`)).toBe(false);
    expect(service.isCookieValid("not-a-cookie")).toBe(false);
    expect(service.isCookieValid(`1000.${signature}`)).toBe(false); // expired
    expect(service.isCookieValid(cookieWithLife(100 * DAY_MS))).toBe(false); // over cap
  });

  it("flags renewal only under the 15-day threshold", () => {
    expect(service.cookieNeedsRenewal(cookieWithLife(20 * DAY_MS))).toBe(false);
    expect(service.cookieNeedsRenewal(cookieWithLife(10 * DAY_MS))).toBe(true);
    expect(service.cookieNeedsRenewal(cookieWithLife(60 * 60 * 1000))).toBe(true);
    expect(service.cookieNeedsRenewal("garbage")).toBe(false);
  });
});

describe("AdminGateController — GET /admin-gate/status sliding renewal", () => {
  let app: INestApplication;
  const service = new AdminGateService();

  beforeAll(async () => {
    process.env.ADMIN_GATE_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminGateController],
      providers: [AdminGateService],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("re-issues a fresh 30-day cookie + mirror for an AGING credential", async () => {
    const aging = cookieWithLife(10 * DAY_MS);
    const response = await request(app.getHttpServer())
      .get("/api/admin-gate/status")
      .set("Cookie", `${ADMIN_GATE_COOKIE}=${aging}`)
      .expect(200);

    expect(response.body).toMatchObject({ ok: true });
    const rawCookies = response.headers["set-cookie"];
    const setCookies: string[] = Array.isArray(rawCookies)
      ? rawCookies.map(String)
      : rawCookies
        ? [String(rawCookies)]
        : [];
    const names = setCookies.map((c) => c.split("=")[0]);
    expect(names).toContain(ADMIN_GATE_COOKIE);
    expect(names).toContain(ADMIN_GATE_MIRROR_COOKIE);

    const fresh = setCookies
      .find((c) => c.startsWith(`${ADMIN_GATE_COOKIE}=`))!
      .split(";")[0]
      .split("=")
      .slice(1)
      .join("=");
    expect(service.isCookieValid(fresh)).toBe(true);
    expect(service.cookieNeedsRenewal(fresh)).toBe(false);
  });

  it("returns a fresh gateToken for cookie-blocked browsers (header path)", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/admin-gate/status")
      .set("x-admin-gate-token", cookieWithLife(5 * DAY_MS))
      .expect(200);
    expect(typeof response.body.gateToken).toBe("string");
    expect(service.isCookieValid(response.body.gateToken)).toBe(true);
    expect(service.cookieNeedsRenewal(response.body.gateToken)).toBe(false);
  });

  it("does NOT set cookies or a token when the credential is fresh", async () => {
    const { value } = service.issueCookie();
    const response = await request(app.getHttpServer())
      .get("/api/admin-gate/status")
      .set("Cookie", `${ADMIN_GATE_COOKIE}=${value}`)
      .expect(200);
    expect(response.body.gateToken).toBeUndefined();
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("401 and no cookies when the door is locked", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/admin-gate/status")
      .expect(401);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });
});
