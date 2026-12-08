import {
  BadRequestException,
  Patch,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Request } from "express";

import { RateLimitService, assertIpBudget, RATE_LIMITS, clientIpFromRequest } from "../common/rate-limit/rate-limit.service";
import { PrismaService } from "../prisma/prisma.service";
import { DefaultAuthGuard } from "../auth/defaultAuth.guard";
import { Public } from "../decorators/public.decorator";

import {
  ANALYTICS_EVENT_TYPES,
  ANALYTICS_INTERVALS,
  AnalyticsEventType,
  AnalyticsInterval,
  AnalyticsService,
} from "./analytics.service";

// ═══════════════════════════════════════════════════════════════════════
// Product analytics API (Task 72)
//
//   POST /analytics/events    — PUBLIC ingest, PAGE_VIEW only, IP-budgeted.
//                               Records PUBLIC (signed-out) visitors only:
//                               authenticated pings are silently dropped.
//                               SIGNUP/LOGIN/DELIVERY_CREATED are recorded
//                               server-side ONLY and are rejected here so a
//                               client can never forge business metrics.
//   GET  /analytics/overview  — ADMIN: totals + deltas + daily/monthly +
//                               cumulative in one payload.
//   GET  /analytics/timeseries— ADMIN: gap-free bucketed series.
//   GET  /analytics/records   — ADMIN: raw append-only ledger, paginated.
// ═══════════════════════════════════════════════════════════════════════

@UseGuards(DefaultAuthGuard)
@Controller("analytics")
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly jwt: JwtService
  ) {}

  // ── Public ingest ────────────────────────────────────────────────────

  @Public()
  @Post("events")
  async ingest(@Body() body: any, @Req() request: Request): Promise<{ ok: true }> {
    // Client-claimable events are PAGE_VIEW only — everything else is
    // recorded by the server where the action actually happens.
    if (body?.type !== "PAGE_VIEW") {
      throw new BadRequestException("Only PAGE_VIEW events are accepted from clients");
    }

    // Flood budget: generous for honest SPA navigation, hostile to scripts.
    assertIpBudget(
      request,
      "analytics-ingest",
      this.rateLimit,
      RATE_LIMITS.ANALYTICS_INGEST_PER_IP
    );

    const user = await this.resolveOptionalUser(request);

    // Page views are a PUBLIC-visitor metric: once the visitor is signed
    // in we no longer record their navigation (product decision — the
    // ledger tracks marketing-site traffic, and dropping authenticated
    // pings also keeps the table lean for the sessionization queries).
    // Still respond { ok: true } so stale clients get a silent success.
    if (user) {
      return { ok: true };
    }

    // recordSafe never throws — a ledger hiccup can never 500 the ping.
    await this.analytics.recordSafe({
      type: "PAGE_VIEW",
      userId: null,
      role: null,
      sessionId: body?.sessionId,
      path: body?.path,
      referrer: body?.referrer,
      userAgent: request.headers["user-agent"],
      ip: clientIpFromRequest(request),
    });

    return { ok: true };
  }

  // ── Admin queries ────────────────────────────────────────────────────

  @Get("overview")
  async overview(
    @Req() request: Request,
    @Query("from") from?: string,
    @Query("to") to?: string
  ): Promise<any> {
    this.assertAdmin(request);
    return this.analytics.overview({
      from: this.parseDate(from, "from") ?? undefined,
      to: this.parseDate(to, "to") ?? undefined,
    });
  }

  @Get("timeseries")
  async timeseries(
    @Req() request: Request,
    @Query("interval") interval?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("type") type?: string
  ): Promise<any> {
    this.assertAdmin(request);
    const resolvedTo = this.parseDate(to, "to") ?? new Date();
    const resolvedInterval = this.parseInterval(interval);
    const resolvedFrom =
      this.parseDate(from, "from") ??
      new Date(
        resolvedTo.getTime() -
          (resolvedInterval === "hour" ? 24 : 30) * 60 * 60 * 1000
      );

    return this.analytics.timeseries({
      interval: resolvedInterval,
      from: resolvedFrom,
      to: resolvedTo,
      type: this.parseEventType(type),
    });
  }

  @Get("records")
  async records(
    @Req() request: Request,
    @Query("type") type?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string
  ): Promise<any> {
    this.assertAdmin(request);
    return this.analytics.records({
      type: this.parseEventType(type),
      from: this.parseDate(from, "from"),
      to: this.parseDate(to, "to"),
      page: page ? Number(page) : null,
      pageSize: pageSize ? Number(pageSize) : null,
    });
  }

  // ── Metrics retention (admin) ────────────────────────────────────────

  /** Retention window + last purge run + rollup size. */
  @Get("retention/status")
  async retentionStatus(@Req() request: Request): Promise<any> {
    this.assertAdmin(request);
    return this.analytics.getRetentionStatus();
  }

  /** Run the roll-up-and-purge now (idempotent, advisory-locked). */
  @Patch("retention/run")
  async retentionRun(@Req() request: Request): Promise<any> {
    this.assertAdmin(request);
    const stats = await this.analytics.purgeOldRows();
    return { ok: true, ...stats };
  }

  /** Set the retention window (30–3650 days). */
  @Patch("retention/days")
  async retentionDays(
    @Req() request: Request,
    @Body("retentionDays") retentionDays?: number
  ): Promise<any> {
    this.assertAdmin(request);
    const days = Number(retentionDays);
    if (!Number.isFinite(days) || days < 30 || days > 3650) {
      throw new BadRequestException("retentionDays must be between 30 and 3650");
    }
    await this.analytics.setMetricsRetentionDays(days);
    return { ok: true, ...(await this.analytics.getRetentionStatus()) };
  }

  /**
   * Spam radar — driver-registration attempts blocked by the mobile-only
   * user-agent guard (BlockedSignup ledger: timestamp, IP, user agent,
   * attempted email, reason). ADMIN-only like every other query here.
   */
  @Get("blocked-signups")
  async blockedSignups(
    @Req() request: Request,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string
  ): Promise<any> {
    this.assertAdmin(request);
    return this.analytics.blockedSignups({
      from: this.parseDate(from, "from"),
      to: this.parseDate(to, "to"),
      page: page ? Number(page) : null,
      pageSize: pageSize ? Number(pageSize) : null,
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** ADMIN-only gate (same contract as the hardened business controllers). */
  private assertAdmin(request: Request): void {
    const user: any = (request as any).user ?? null;
    const isAdmin = Array.isArray(user?.roles) && user.roles.includes("ADMIN");
    if (!isAdmin) {
      throw new ForbiddenException("Admin access required");
    }
  }

  /**
   * Optional identity probe for public pings: verify the Bearer token when
   * one is present so SIGNED-IN visitors can be skipped (page views are a
   * public-visitor metric); anything else (no token, expired, garbage) is
   * an anonymous visitor — NEVER a 401.
   */
  private async resolveOptionalUser(
    request: Request
  ): Promise<{ id: string; roles?: string[] } | null> {
    const header = request.headers["authorization"];
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
    const token = header.slice("Bearer ".length).trim();
    if (!token) return null;

    try {
      const payload: any = await this.jwt.verifyAsync(token);
      const userId: unknown = payload?.sub ?? payload?.id;
      if (!userId || typeof userId !== "string") return null;

      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, roles: true, isActive: true },
      });
      if (!user || user.isActive === false) return null;
      return user as unknown as { id: string; roles?: string[] };
    } catch {
      return null;
    }
  }

  private parseEventType(value: unknown): AnalyticsEventType | null {
    if (typeof value !== "string" || !value.trim()) return null;
    if (!(ANALYTICS_EVENT_TYPES as readonly string[]).includes(value)) {
      throw new BadRequestException(`Unknown analytics event type: ${value}`);
    }
    return value as AnalyticsEventType;
  }

  private parseInterval(value: unknown): AnalyticsInterval {
    const resolved = (typeof value === "string" && value.trim()) || "day";
    if (!(ANALYTICS_INTERVALS as readonly string[]).includes(resolved)) {
      throw new BadRequestException("interval must be hour, day or month");
    }
    return resolved as AnalyticsInterval;
  }

  private parseDate(value: unknown, name: string): Date | null {
    if (typeof value !== "string" || !value.trim()) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`${name} must be a valid ISO date`);
    }
    return date;
  }
}
