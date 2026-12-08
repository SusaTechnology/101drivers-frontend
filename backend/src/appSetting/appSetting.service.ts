import {
  BadRequestException,
  Injectable,
} from "@nestjs/common";
import {
  AppSetting as PrismaAppSetting,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../prisma/prisma.service";
import { AppSettingServiceBase } from "./base/appSetting.service.base";
import { AppSettingDomain } from "../domain/appSetting/appSetting.domain";
import { AppSettingPolicyService } from "../domain/appSetting/appSettingPolicy.service";

import {
  LandingPageSettingsResponseDto,
  UpdateLandingPageSettingsBody,
  DeliverySettingsResponseDto,
  UpdateDeliverySettingsBody,
  ReferralProgramSettingsResponseDto,
  UpdateReferralProgramSettingsBody,
  ReferralRewardTrigger,
  ReferralTimeLimitMode,
  ReferralPayoutModelDto,
  ReferralReferrerRole,
  ReferralRoleMatrix,
  WhatsappSupportSettingsResponseDto,
  UpdateWhatsappSupportSettingsBody,
  SOCIAL_LINK_PLATFORMS,
  SocialLinkPlatformKey,
  SocialLinks,
  QuoteUsageLimitsResponseDto,
  UpdateQuoteUsageLimitsBody,
  DriverFeedSuggestionSettingsResponseDto,
  UpdateDriverFeedSuggestionSettingsBody,
} from "./dto/appSetting.dto";
// Default policy lives in a standalone module so the DB seed shares the
// EXACT same values — service fallback and seeded row can never drift.
import { defaultReferralProgramSettings } from "./referral-program-defaults";
export { defaultReferralProgramSettings };
import {
  PayoutSettings,
  PAYOUT_SETTINGS_KEY,
  normalizePayoutSettings,
  notifyPayoutSettingsChanged,
} from "./payout-settings";
import {
  QUOTE_USAGE_LIMITS_KEY,
  normalizeQuoteUsageLimits,
} from "./quote-usage-limits";

const LANDING_PAGE_SETTINGS_KEY = "LANDING_PAGE_SETTINGS";
const DELIVERY_SETTINGS_KEY = "DELIVERY_SETTINGS";
const REFERRAL_PROGRAM_SETTINGS_KEY = "REFERRAL_PROGRAM_SETTINGS";
// Exported: the notification engine reads this AppSetting row directly
// (via prisma, to avoid a module-dependency cycle) to build the WhatsApp
// deep link for customer delivery emails — it needs the same key string.
export const WHATSAPP_SUPPORT_SETTINGS_KEY = "WHATSAPP_SUPPORT_SETTINGS";

// AB5: the suggested "Show me jobs that pay at least $___" placeholder
// shown on the driver Preferences screen. A PLACEHOLDER ONLY — never
// written to a driver's settings unless the driver edits and applies it.
// Admin-editable so ops can retune the suggestion without a redeploy.
export const DRIVER_FEED_SUGGESTION_KEY = "DRIVER_FEED_SUGGESTION_SETTINGS";
export const DEFAULT_DRIVER_FEED_SUGGESTION_MIN_PAYOUT = 30;

/**
 * Fallback WhatsApp click-to-chat link — used when no admin has ever
 * saved a value in AppSetting. MUST stay in sync with the frontend
 * fallback constant in src/components/shared/WhatsAppSupportButton.tsx
 * (both originate from the originally hardcoded wa.me link).
 */
export const DEFAULT_WHATSAPP_SUPPORT_URL = "https://wa.me/message/YQXTDFV6STKUP1";

/**
 * Day-one social profiles — served by the PUBLIC settings endpoint when no
 * admin has ever saved the "WhatsApp & Social Links" settings (row missing,
 * or a legacy row that predates the social map). These mirror the profiles
 * the site footer used to hardcode; the DB row wins the moment an admin
 * saves the Config Hub dialog (which persists the current values, making
 * the database the single source of truth from then on).
 */
export const DEFAULT_SOCIAL_LINKS: SocialLinks = {
  instagram: "https://www.instagram.com/101drivers",
  x: "https://x.com/101drivers",
  youtube: "https://www.youtube.com/@101Drivers",
};

/**
 * Append a pre-filled "text" message to the admin-configured WhatsApp
 * click-to-chat link, producing a ready-to-open deep link:
 *   https://wa.me/14243132168?text=Hi%2C%20I%20have%20a%20question...
 *
 * The BASE link always comes from the DB (WHATSAPP_SUPPORT_SETTINGS.
 * supportUrl) — never hardcoded — so ops can rotate the number at any
 * time from the admin Config Hub and every email picks it up.
 *
 * Any pre-existing "text" param on the stored link is replaced (our
 * delivery-specific message must win). Uses encodeURIComponent (spaces
 * → %20) — the format WhatsApp's own docs use for wa.me links.
 */
export function buildWhatsappDeepLink(
  supportUrl: string,
  message: string,
): string {
  const base = (supportUrl ?? "").trim();
  if (!base) return base;

  let cleanBase = base;
  try {
    const parsed = new URL(base);
    if (parsed.searchParams.has("text")) {
      parsed.searchParams.delete("text");
      cleanBase = parsed.toString();
    }
  } catch {
    // Not parseable — append to the raw string below rather than
    // throwing: a slightly ugly link beats a missing support link.
  }

  const joiner = cleanBase.includes("?") ? "&" : "?";
  return `${cleanBase}${joiner}text=${encodeURIComponent(message)}`;
}

/** Hosts the support link is allowed to point at. wa.me short links
 * (number or /message/ code), the api.whatsapp.com send flow, and
 * chat.whatsapp.com group invites all open a WhatsApp chat. */
const WHATSAPP_ALLOWED_HOSTS = [
  "wa.me",
  "api.whatsapp.com",
  "chat.whatsapp.com",
];

type LandingPageSettingsValue = {
  fundraisingEnabled: boolean;
  dealerLeadEnabled: boolean;
  investorLeadEnabled: boolean;

  investorDeckTitle: string | null;
  investorDeckUrl: string | null;
  investorDeckFilename: string | null;
  investorDeckUploadedAt: string | null;

  dealerLeadCtaTitle: string | null;
  dealerLeadCtaDescription: string | null;

  investorLeadCtaTitle: string | null;
  investorLeadCtaDescription: string | null;
};

@Injectable()
export class AppSettingService extends AppSettingServiceBase {
  constructor(
    protected readonly prisma: PrismaService,
    private readonly domain: AppSettingDomain,
    private readonly policy: AppSettingPolicyService
  ) {
    super(prisma);
  }

  // ============================================================
  // BASE CRUD (keep as is)
  // ============================================================

  async count(
    args: Omit<Prisma.AppSettingCountArgs, "select"> = {}
  ): Promise<number> {
    return this.prisma.appSetting.count(args);
  }

  async appSettings(args: Prisma.AppSettingFindManyArgs): Promise<any[]> {
    return this.domain.findMany(args);
  }

  async appSetting(args: Prisma.AppSettingFindUniqueArgs): Promise<any | null> {
    return this.domain.findUnique(args.where, args.select);
  }

  async createAppSetting(args: Prisma.AppSettingCreateArgs): Promise<any> {
    const normalizedData = this.normalizeCreateData(args.data);

    await this.policy.beforeCreate(this.prisma as any, normalizedData);

    const created = await this.prisma.appSetting.create({
      ...args,
      data: normalizedData,
    });

    return this.domain.findUnique({ id: created.id });
  }

  async updateAppSetting(args: Prisma.AppSettingUpdateArgs): Promise<any> {
    const normalizedData = this.normalizeUpdateData(args.data);

    await this.policy.beforeUpdate(
      this.prisma as any,
      (args.where as any)?.id,
      normalizedData
    );

    const updated = await this.prisma.appSetting.update({
      ...args,
      data: normalizedData,
    });

    return this.domain.findUnique({ id: updated.id });
  }

  async deleteAppSetting(
    args: Prisma.AppSettingDeleteArgs
  ): Promise<PrismaAppSetting> {
    await this.policy.beforeDelete(this.prisma as any, (args.where as any)?.id);
    return this.prisma.appSetting.delete(args);
  }

  // ============================================================
  // LANDING PAGE SETTINGS (CUSTOM LOGIC)
  // ============================================================

  private getDefaultLandingPageSettings(): LandingPageSettingsValue {
    return {
      fundraisingEnabled: true,
      dealerLeadEnabled: true,
      investorLeadEnabled: true,

      investorDeckTitle: null,
      investorDeckUrl: null,
      investorDeckFilename: null,
      investorDeckUploadedAt: null,

      dealerLeadCtaTitle: "Onboard My Dealership",
      dealerLeadCtaDescription:
        "Request a call and get your dealership onboarded.",

      investorLeadCtaTitle: "Request Investor Deck",
      investorLeadCtaDescription:
        "Support, sponsor, donate, or request the investor deck.",
    };
  }

  async getLandingPageSettings(): Promise<LandingPageSettingsResponseDto> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: LANDING_PAGE_SETTINGS_KEY },
      select: { value: true },
    });

    const defaults = this.getDefaultLandingPageSettings();

    const value =
      row?.value && typeof row.value === "object"
        ? (row.value as Partial<LandingPageSettingsValue>)
        : {};

    return {
      ...defaults,
      ...value,
    };
  }

  async getPublicLandingPageSettings(): Promise<
    Omit<LandingPageSettingsResponseDto, "investorDeckFilename" | "investorDeckUploadedAt">
  > {
    const full = await this.getLandingPageSettings();

    return {
      fundraisingEnabled: full.fundraisingEnabled,
      dealerLeadEnabled: full.dealerLeadEnabled,
      investorLeadEnabled: full.investorLeadEnabled,

      investorDeckTitle: full.investorDeckTitle,
      investorDeckUrl: full.investorDeckUrl,

      dealerLeadCtaTitle: full.dealerLeadCtaTitle,
      dealerLeadCtaDescription: full.dealerLeadCtaDescription,

      investorLeadCtaTitle: full.investorLeadCtaTitle,
      investorLeadCtaDescription: full.investorLeadCtaDescription,
    };
  }

  async updateLandingPageSettings(
    input: UpdateLandingPageSettingsBody
  ): Promise<LandingPageSettingsResponseDto> {
    const current = await this.getLandingPageSettings();

    const next: LandingPageSettingsValue = {
      ...current,
      ...input,

      investorDeckTitle: this.cleanNullableString(
        input.investorDeckTitle ?? current.investorDeckTitle
      ),

      investorDeckUrl: this.cleanNullableString(
        input.investorDeckUrl ?? current.investorDeckUrl
      ),

      investorDeckFilename: this.cleanNullableString(
        input.investorDeckFilename ?? current.investorDeckFilename
      ),

      dealerLeadCtaTitle: this.cleanNullableString(
        input.dealerLeadCtaTitle ?? current.dealerLeadCtaTitle
      ),

      dealerLeadCtaDescription: this.cleanNullableString(
        input.dealerLeadCtaDescription ?? current.dealerLeadCtaDescription
      ),

      investorLeadCtaTitle: this.cleanNullableString(
        input.investorLeadCtaTitle ?? current.investorLeadCtaTitle
      ),

      investorLeadCtaDescription: this.cleanNullableString(
        input.investorLeadCtaDescription ??
          current.investorLeadCtaDescription
      ),

      investorDeckUploadedAt:
        input.investorDeckUrl !== undefined
          ? input.investorDeckUrl
            ? new Date().toISOString()
            : null
          : current.investorDeckUploadedAt,
    };

    await this.prisma.appSetting.upsert({
      where: { key: LANDING_PAGE_SETTINGS_KEY },
      create: {
        key: LANDING_PAGE_SETTINGS_KEY,
        value: next as any,
      },
      update: {
        value: next as any,
      },
    });

    return next;
  }

  // ============================================================
  // DELIVERY SETTINGS (max radius + transit buffer + close penalty)
  // ============================================================

  /** Default close/cancel penalty fee (dollars) — matches the delivery
   * close-penalty engine's built-in fallback so service and engine can
   * never disagree about the default. */
  static readonly DEFAULT_CLOSE_PENALTY_FEE_DOLLARS = 48;

  async getDeliverySettings(): Promise<{
    maximumRadiusMiles: number;
    transitBufferMinutes: number;
    closePenaltyFeeDollars: number;
  }> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: DELIVERY_SETTINGS_KEY },
      select: { value: true },
    });

    const defaults = {
      maximumRadiusMiles: 25,
      transitBufferMinutes: 60,
      closePenaltyFeeDollars:
        AppSettingService.DEFAULT_CLOSE_PENALTY_FEE_DOLLARS,
    };
    const value = row?.value && typeof row.value === "object" ? row.value : {};
    const merged = { ...defaults, ...value };

    // Sanitize the penalty fee: must be a finite number >= 0, otherwise
    // fall back to the default (protects against a hand-edited DB row).
    if (
      typeof merged.closePenaltyFeeDollars !== "number" ||
      !Number.isFinite(merged.closePenaltyFeeDollars) ||
      merged.closePenaltyFeeDollars < 0
    ) {
      merged.closePenaltyFeeDollars =
        AppSettingService.DEFAULT_CLOSE_PENALTY_FEE_DOLLARS;
    }

    return merged;
  }

  async updateDeliverySettings(input: {
    maximumRadiusMiles?: number;
    transitBufferMinutes?: number;
    closePenaltyFeeDollars?: number;
  }): Promise<{
    maximumRadiusMiles: number;
    transitBufferMinutes: number;
    closePenaltyFeeDollars: number;
  }> {
    const current = await this.getDeliverySettings();
    const next = {
      maximumRadiusMiles: input.maximumRadiusMiles ?? current.maximumRadiusMiles,
      transitBufferMinutes:
        input.transitBufferMinutes ?? current.transitBufferMinutes,
      closePenaltyFeeDollars:
        input.closePenaltyFeeDollars ?? current.closePenaltyFeeDollars,
    };

    await this.prisma.appSetting.upsert({
      where: { key: DELIVERY_SETTINGS_KEY },
      create: { key: DELIVERY_SETTINGS_KEY, value: next as any },
      update: { value: next as any },
    });

    return next;
  }

  // ============================================================
  // PAYOUT SETTINGS (admin-configurable driver payout cadence)
  // ============================================================
  // Weekly sweep is THE payout rail (see payout-settings.ts for the
  // design contract). Values are normalized in payout-settings.ts so the
  // service, the payout engine, and the scheduler can never disagree.
  // NOTE: weeklyCron/weeklyTimezone changes apply IMMEDIATELY — the save
  // notifies the scheduler, which re-registers its cron in-process (no
  // restart). The other flags are read live by the engine on every use.
  async getPayoutSettings(): Promise<PayoutSettings> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: PAYOUT_SETTINGS_KEY },
      select: { value: true },
    });
    return normalizePayoutSettings(row?.value);
  }

  async updatePayoutSettings(
    input: Partial<PayoutSettings>,
  ): Promise<PayoutSettings> {
    const current = await this.getPayoutSettings();
    const next = normalizePayoutSettings({ ...current, ...input });

    await this.prisma.appSetting.upsert({
      where: { key: PAYOUT_SETTINGS_KEY },
      create: { key: PAYOUT_SETTINGS_KEY, value: next as any },
      update: { value: next as any },
    });

    // Instant-apply: publish AFTER the value is persisted so the scheduler
    // re-registers its cron right away (schedule edits no longer wait for
    // the 5-min watchdog tick). Flag-only saves that change nothing are
    // skipped to avoid pointless cron churn. Listener failures are
    // isolated inside notifyPayoutSettingsChanged — they can never fail
    // this save, and the scheduler's watchdog re-syncs as a safety net.
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await notifyPayoutSettingsChanged(next);
    }

    return next;
  }

  // ============================================================
  // REFERRAL PROGRAM SETTINGS (admin-configurable, tiered model)
  // ============================================================
  // Drives the driver referral program. The referrer earns
  // `referrerRewardAmount` for every `referralThreshold` of
  // SUCCESSFUL referrals (tiered). The referred driver earns a
  // one-shot `referredRewardAmount` when their referral becomes
  // successful (per-referral).
  //
  // Per-referral policy (rewardTrigger, requiredDeliveries, window
  // dates, referredRewardAmount) is SNAPSHOT onto each Referral row
  // at applyReferral time. The referrer-tier policy (referralThreshold,
  // referrerRewardAmount) is read LIVE at trigger time so the admin
  // can adjust incentives mid-program.
  // ============================================================

  /**
   * V3.1 — sanitize a stored/submitted role matrix against a fallback.
   * Every missing/malformed role row or cell falls back to the fallback
   * matrix (defaults on read, current values on update) — a partial or
   * corrupt blob can never break the referral flow.
   */
  private sanitizeReferralRoleMatrix(
    v: unknown,
    fallback: ReferralRoleMatrix
  ): ReferralRoleMatrix {
    const roles: ReferralReferrerRole[] = ["DRIVER", "PERSONAL", "BUSINESS"];
    const input = (v && typeof v === "object" ? v : {}) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    const out = {} as ReferralRoleMatrix;
    for (const row of roles) {
      out[row] = {} as Record<ReferralReferrerRole, boolean>;
      for (const cell of roles) {
        out[row][cell] =
          typeof input[row]?.[cell] === "boolean"
            ? (input[row]![cell] as boolean)
            : fallback[row][cell];
      }
    }
    return out;
  }

  /**
   * Read the live referral program config. Returns the default policy
   * if no row exists yet, or a merged shape if the stored row is
   * partial (legacy / future-tolerant).
   */
  async getReferralProgramSettings(): Promise<ReferralProgramSettingsResponseDto> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: REFERRAL_PROGRAM_SETTINGS_KEY },
      select: { value: true },
    });

    const defaults = defaultReferralProgramSettings();

    if (!row?.value || typeof row.value !== "object") {
      return defaults;
    }

    const v = row.value as Partial<ReferralProgramSettingsResponseDto>;

    // Merge with defaults so a partial / legacy value blob still
    // returns a complete shape — every field has a sane fallback.
    return {
      isActive: typeof v.isActive === "boolean" ? v.isActive : defaults.isActive,
      rewardTrigger:
        v.rewardTrigger === ReferralRewardTrigger.ON_APPROVED ||
        v.rewardTrigger === ReferralRewardTrigger.ON_DELIVERIES_COMPLETED
          ? v.rewardTrigger
          : defaults.rewardTrigger,
      requiredDeliveries:
        typeof v.requiredDeliveries === "number" &&
        Number.isFinite(v.requiredDeliveries) &&
        v.requiredDeliveries >= 1
          ? Math.floor(v.requiredDeliveries)
          : defaults.requiredDeliveries,
      timeLimitMode:
        v.timeLimitMode === ReferralTimeLimitMode.CALENDAR_RANGE ||
        v.timeLimitMode === ReferralTimeLimitMode.FOREVER
          ? v.timeLimitMode
          : defaults.timeLimitMode,
      windowStartDate:
        typeof v.windowStartDate === "string" ? v.windowStartDate : defaults.windowStartDate,
      windowEndDate:
        typeof v.windowEndDate === "string" ? v.windowEndDate : defaults.windowEndDate,
      referrerRewardAmount:
        typeof v.referrerRewardAmount === "number" &&
        Number.isFinite(v.referrerRewardAmount) &&
        v.referrerRewardAmount >= 0
          ? v.referrerRewardAmount
          : defaults.referrerRewardAmount,
      referralThreshold:
        typeof v.referralThreshold === "number" &&
        Number.isFinite(v.referralThreshold) &&
        v.referralThreshold >= 1
          ? Math.floor(v.referralThreshold)
          : defaults.referralThreshold,
      referredGetsReward:
        typeof v.referredGetsReward === "boolean" ? v.referredGetsReward : defaults.referredGetsReward,
      referredRewardAmount:
        typeof v.referredRewardAmount === "number" && Number.isFinite(v.referredRewardAmount) && v.referredRewardAmount >= 0
          ? v.referredRewardAmount
          : v.referredGetsReward === false
            ? null
            : defaults.referredRewardAmount,
      // ── PER_DELIVERY model fields (Phase 2) ──
      payoutModel:
        v.payoutModel === ReferralPayoutModelDto.TIERED ||
        v.payoutModel === ReferralPayoutModelDto.PER_DELIVERY
          ? v.payoutModel
          : defaults.payoutModel,
      // V2 spec: type-specific amounts
      perDeliveryPersonalReferrerAmountCents:
        typeof v.perDeliveryPersonalReferrerAmountCents === "number" &&
        Number.isFinite(v.perDeliveryPersonalReferrerAmountCents) &&
        v.perDeliveryPersonalReferrerAmountCents >= 0
          ? Math.floor(v.perDeliveryPersonalReferrerAmountCents)
          : defaults.perDeliveryPersonalReferrerAmountCents,
      perDeliveryBusinessReferrerAmountCents:
        typeof v.perDeliveryBusinessReferrerAmountCents === "number" &&
        Number.isFinite(v.perDeliveryBusinessReferrerAmountCents) &&
        v.perDeliveryBusinessReferrerAmountCents >= 0
          ? Math.floor(v.perDeliveryBusinessReferrerAmountCents)
          : defaults.perDeliveryBusinessReferrerAmountCents,
      perDeliveryDriverReferrerAmountCents:
        typeof v.perDeliveryDriverReferrerAmountCents === "number" &&
        Number.isFinite(v.perDeliveryDriverReferrerAmountCents) &&
        v.perDeliveryDriverReferrerAmountCents >= 0
          ? Math.floor(v.perDeliveryDriverReferrerAmountCents)
          : defaults.perDeliveryDriverReferrerAmountCents,
      // OLD: uniform amount — kept for backward compat
      perDeliveryReferrerAmountCents:
        typeof v.perDeliveryReferrerAmountCents === "number" &&
        Number.isFinite(v.perDeliveryReferrerAmountCents) &&
        v.perDeliveryReferrerAmountCents >= 0
          ? Math.floor(v.perDeliveryReferrerAmountCents)
          : defaults.perDeliveryReferrerAmountCents,
      perDeliveryReferredBonusCents:
        typeof v.perDeliveryReferredBonusCents === "number" &&
        Number.isFinite(v.perDeliveryReferredBonusCents) &&
        v.perDeliveryReferredBonusCents >= 0
          ? Math.floor(v.perDeliveryReferredBonusCents)
          : defaults.perDeliveryReferredBonusCents,
      perDeliveryBonusTriggerCount:
        typeof v.perDeliveryBonusTriggerCount === "number" &&
        Number.isFinite(v.perDeliveryBonusTriggerCount) &&
        v.perDeliveryBonusTriggerCount >= 1
          ? Math.floor(v.perDeliveryBonusTriggerCount)
          : defaults.perDeliveryBonusTriggerCount,
      // ── V3 spec: window + business/residential programs ──
      referralWindowDays:
        typeof v.referralWindowDays === "number" &&
        Number.isFinite(v.referralWindowDays) &&
        v.referralWindowDays >= 1
          ? Math.floor(v.referralWindowDays)
          : defaults.referralWindowDays,
      businessReferralAmountCents:
        typeof v.businessReferralAmountCents === "number" &&
        Number.isFinite(v.businessReferralAmountCents) &&
        v.businessReferralAmountCents >= 0
          ? Math.floor(v.businessReferralAmountCents)
          : defaults.businessReferralAmountCents,
      residentialReferralAmountCents:
        typeof v.residentialReferralAmountCents === "number" &&
        Number.isFinite(v.residentialReferralAmountCents) &&
        v.residentialReferralAmountCents >= 0
          ? Math.floor(v.residentialReferralAmountCents)
          : defaults.residentialReferralAmountCents,
      businessReferralRollingCapCents:
        typeof v.businessReferralRollingCapCents === "number" &&
        Number.isFinite(v.businessReferralRollingCapCents) &&
        v.businessReferralRollingCapCents >= 0
          ? Math.floor(v.businessReferralRollingCapCents)
          : defaults.businessReferralRollingCapCents,
      customerReferralsEnabled:
        typeof v.customerReferralsEnabled === "boolean"
          ? v.customerReferralsEnabled
          : defaults.customerReferralsEnabled,
      driverReferralsEnabled:
        typeof v.driverReferralsEnabled === "boolean"
          ? v.driverReferralsEnabled
          : defaults.driverReferralsEnabled,
      referralRoleMatrix: this.sanitizeReferralRoleMatrix(
        v.referralRoleMatrix,
        defaults.referralRoleMatrix
      ),
    };
  }

  async updateReferralProgramSettings(
    input: UpdateReferralProgramSettingsBody
  ): Promise<ReferralProgramSettingsResponseDto> {
    const current = await this.getReferralProgramSettings();

    // Compute the next shape, merging partial input onto current.
    const next: ReferralProgramSettingsResponseDto = {
      isActive: input.isActive != null ? input.isActive : current.isActive,
      rewardTrigger: input.rewardTrigger != null ? input.rewardTrigger : current.rewardTrigger,
      requiredDeliveries:
        input.requiredDeliveries != null
          ? Math.floor(Number(input.requiredDeliveries))
          : current.requiredDeliveries,
      timeLimitMode: input.timeLimitMode != null ? input.timeLimitMode : current.timeLimitMode,
      windowStartDate:
        input.windowStartDate !== undefined
          ? input.windowStartDate
          : current.windowStartDate,
      windowEndDate:
        input.windowEndDate !== undefined ? input.windowEndDate : current.windowEndDate,
      referrerRewardAmount:
        input.referrerRewardAmount != null
          ? Number(input.referrerRewardAmount)
          : current.referrerRewardAmount,
      referralThreshold:
        input.referralThreshold != null
          ? Math.floor(Number(input.referralThreshold))
          : current.referralThreshold,
      referredGetsReward:
        input.referredGetsReward != null ? input.referredGetsReward : current.referredGetsReward,
      referredRewardAmount:
        input.referredRewardAmount !== undefined
          ? input.referredRewardAmount
          : current.referredRewardAmount,
      // ── PER_DELIVERY model fields (Phase 2) ──
      payoutModel:
        input.payoutModel != null ? input.payoutModel : current.payoutModel,
      // V2 spec: type-specific amounts
      perDeliveryPersonalReferrerAmountCents:
        input.perDeliveryPersonalReferrerAmountCents != null
          ? Math.floor(Number(input.perDeliveryPersonalReferrerAmountCents))
          : current.perDeliveryPersonalReferrerAmountCents,
      perDeliveryBusinessReferrerAmountCents:
        input.perDeliveryBusinessReferrerAmountCents != null
          ? Math.floor(Number(input.perDeliveryBusinessReferrerAmountCents))
          : current.perDeliveryBusinessReferrerAmountCents,
      perDeliveryDriverReferrerAmountCents:
        input.perDeliveryDriverReferrerAmountCents != null
          ? Math.floor(Number(input.perDeliveryDriverReferrerAmountCents))
          : current.perDeliveryDriverReferrerAmountCents,
      // OLD: uniform amount — kept for backward compat
      perDeliveryReferrerAmountCents:
        input.perDeliveryReferrerAmountCents != null
          ? Math.floor(Number(input.perDeliveryReferrerAmountCents))
          : current.perDeliveryReferrerAmountCents,
      perDeliveryReferredBonusCents:
        input.perDeliveryReferredBonusCents != null
          ? Math.floor(Number(input.perDeliveryReferredBonusCents))
          : current.perDeliveryReferredBonusCents,
      perDeliveryBonusTriggerCount:
        input.perDeliveryBonusTriggerCount != null
          ? Math.floor(Number(input.perDeliveryBonusTriggerCount))
          : current.perDeliveryBonusTriggerCount,
      // ── V3 spec: window + business/residential programs ──
      referralWindowDays:
        input.referralWindowDays != null
          ? Math.floor(Number(input.referralWindowDays))
          : current.referralWindowDays,
      businessReferralAmountCents:
        input.businessReferralAmountCents != null
          ? Math.floor(Number(input.businessReferralAmountCents))
          : current.businessReferralAmountCents,
      residentialReferralAmountCents:
        input.residentialReferralAmountCents != null
          ? Math.floor(Number(input.residentialReferralAmountCents))
          : current.residentialReferralAmountCents,
      businessReferralRollingCapCents:
        input.businessReferralRollingCapCents != null
          ? Math.floor(Number(input.businessReferralRollingCapCents))
          : current.businessReferralRollingCapCents,
      customerReferralsEnabled:
        input.customerReferralsEnabled != null
          ? input.customerReferralsEnabled
          : current.customerReferralsEnabled,
      driverReferralsEnabled:
        input.driverReferralsEnabled != null
          ? input.driverReferralsEnabled
          : current.driverReferralsEnabled,
      // V3.1: partial matrix input merges cell-by-cell onto current —
      // the admin page sends the full grid, but a partial body (e.g. one
      // row flipped via API) can never wipe the other rows.
      referralRoleMatrix: input.referralRoleMatrix
        ? this.sanitizeReferralRoleMatrix(
            input.referralRoleMatrix,
            current.referralRoleMatrix
          )
        : current.referralRoleMatrix,
    };

    // Cross-field validation: if CALENDAR_RANGE, both dates must be set.
    if (
      next.timeLimitMode === ReferralTimeLimitMode.CALENDAR_RANGE &&
      (!next.windowStartDate || !next.windowEndDate)
    ) {
      throw new Error(
        "Referral program: windowStartDate and windowEndDate are required when timeLimitMode = CALENDAR_RANGE"
      );
    }

    // Cross-field validation: if referredGetsReward=false, clear the referredRewardAmount.
    if (!next.referredGetsReward) {
      next.referredRewardAmount = null;
    } else if (next.referredRewardAmount == null) {
      // If admin just flipped referredGetsReward=true but didn't provide an amount,
      // fall back to the referrerRewardAmount (symmetric default).
      next.referredRewardAmount = next.referrerRewardAmount;
    }

    await this.prisma.appSetting.upsert({
      where: { key: REFERRAL_PROGRAM_SETTINGS_KEY },
      create: { key: REFERRAL_PROGRAM_SETTINGS_KEY, value: next as any },
      update: { value: next as any },
    });

    return next;
  }

  /**
   * Toggle just the `isActive` flag — separate from the full config
   * update so the admin can pause/resume the program WITHOUT having
   * to fill in all the other fields (which the full update endpoint
   * validates).
   *
   * Used by the dedicated "Activate" / "Deactivate" button on the
   * admin UI. Does NOT run cross-field validation — it just flips
   * the boolean on the existing config row.
   *
   * If no config row exists yet, this seeds it with the defaults +
   * the requested isActive value.
   */
  async setReferralProgramActive(isActive: boolean): Promise<ReferralProgramSettingsResponseDto> {
    const current = await this.getReferralProgramSettings();
    const next: ReferralProgramSettingsResponseDto = {
      ...current,
      isActive,
    };
    await this.prisma.appSetting.upsert({
      where: { key: REFERRAL_PROGRAM_SETTINGS_KEY },
      create: { key: REFERRAL_PROGRAM_SETTINGS_KEY, value: next as any },
      update: { value: next as any },
    });
    return next;
  }

  // ============================================================
  // HELPERS
  // ============================================================

  private normalizeCreateData(
    data: Prisma.AppSettingCreateArgs["data"]
  ): Prisma.AppSettingCreateArgs["data"] {
    const normalized: any = { ...data };
    normalized.key = this.trimRequiredString(normalized.key);
    return normalized;
  }

  private normalizeUpdateData(
    data: Prisma.AppSettingUpdateArgs["data"]
  ): Prisma.AppSettingUpdateArgs["data"] {
    const normalized: any = { ...data };
    this.normalizeUpdateStringField(normalized, "key");
    return normalized;
  }

  private trimRequiredString(value: unknown): string {
    if (typeof value !== "string") return value as string;
    return value.trim();
  }

  private normalizeUpdateStringField(
    target: Record<string, any>,
    field: string
  ): void {
    if (!(field in target)) return;

    const raw = target[field];

    if (raw && typeof raw === "object" && "set" in raw) {
      target[field] = {
        ...raw,
        set: this.trimRequiredString(raw.set),
      };
      return;
    }

    target[field] = this.trimRequiredString(raw);
  }

  private cleanNullableString(value?: string | null): string | null {
    if (value == null) return null;
    const trimmed = `${value}`.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  // ============================================================
  // WHATSAPP SUPPORT LINK (admin-editable, public read)
  // Backs every "Message us on WhatsApp" button. Ops rotates the
  // link from the admin Config Hub — no frontend redeploy needed.
  // ============================================================

  private normalizeWhatsappSupportUrl(raw: string): string {
    const trimmed = (raw ?? "").trim();

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException(
        "supportUrl must be a valid absolute URL, e.g. https://wa.me/15551234567",
      );
    }

    if (parsed.protocol !== "https:") {
      throw new BadRequestException(
        "supportUrl must start with https:// (WhatsApp links are never served over http)",
      );
    }

    if (!WHATSAPP_ALLOWED_HOSTS.includes(parsed.hostname.toLowerCase())) {
      throw new BadRequestException(
        "supportUrl must point to wa.me, api.whatsapp.com, or chat.whatsapp.com",
      );
    }

    return parsed.toString();
  }

  async getWhatsappSupportSettings(): Promise<WhatsappSupportSettingsResponseDto> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: WHATSAPP_SUPPORT_SETTINGS_KEY },
      select: { value: true },
    });

    const stored =
      row?.value &&
      typeof row.value === "object" &&
      typeof (row.value as { supportUrl?: unknown }).supportUrl === "string"
        ? ((row.value as { supportUrl: string }).supportUrl || "").trim()
        : "";

    // Social links: respect the stored map once it exists (an admin may
    // have deliberately cleared a platform — null stays null). Serve the
    // day-one defaults only while NO social map has ever been persisted,
    // so the public footer renders real profiles before the first save.
    const storedValue =
      row?.value && typeof row.value === "object"
        ? (row.value as Record<string, unknown>)
        : undefined;
    const hasStoredSocialMap = !!storedValue && "social" in storedValue;

    return {
      supportUrl: stored || DEFAULT_WHATSAPP_SUPPORT_URL,
      social: hasStoredSocialMap
        ? this.readStoredSocialLinks(row?.value)
        : { ...DEFAULT_SOCIAL_LINKS },
    };
  }

  /** Suggested payout minimum shown as a PLACEHOLDER on Preferences. */
  async getDriverFeedSuggestionSettings(): Promise<DriverFeedSuggestionSettingsResponseDto> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: DRIVER_FEED_SUGGESTION_KEY },
      select: { value: true },
    });
    const value = (row?.value ?? {}) as { suggestedMinPayout?: unknown };
    const parsed = Number(value.suggestedMinPayout);
    return {
      suggestedMinPayout:
        Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000
          ? parsed
          : DEFAULT_DRIVER_FEED_SUGGESTION_MIN_PAYOUT,
    };
  }

  async updateDriverFeedSuggestionSettings(
    body: UpdateDriverFeedSuggestionSettingsBody
  ): Promise<DriverFeedSuggestionSettingsResponseDto> {
    const value = { suggestedMinPayout: Math.floor(Number(body.suggestedMinPayout)) };
    await this.prisma.appSetting.upsert({
      where: { key: DRIVER_FEED_SUGGESTION_KEY },
      create: { key: DRIVER_FEED_SUGGESTION_KEY, value: value as any },
      update: { value: value as any },
    });
    return this.getDriverFeedSuggestionSettings();
  }

  async updateWhatsappSupportSettings(
    input: UpdateWhatsappSupportSettingsBody,
  ): Promise<WhatsappSupportSettingsResponseDto> {
    const supportUrl = this.normalizeWhatsappSupportUrl(input.supportUrl);

    // Merge social links: keys absent from the body keep their stored
    // values, explicit "" / null clears the platform. The dialog always
    // sends the full object, but partial payloads stay safe for scripts.
    const existingRow = await this.prisma.appSetting.findUnique({
      where: { key: WHATSAPP_SUPPORT_SETTINGS_KEY },
      select: { value: true },
    });
    const existingSocial = this.readStoredSocialLinks(existingRow?.value);

    const social: SocialLinks = {};
    for (const platform of SOCIAL_LINK_PLATFORMS) {
      const incoming =
        input.social && platform in input.social
          ? input.social[platform as SocialLinkPlatformKey]
          : undefined;
      social[platform] =
        incoming === undefined
          ? existingSocial[platform] ?? null
          : this.normalizeSocialLinkUrl(platform, incoming);
    }

    await this.prisma.appSetting.upsert({
      where: { key: WHATSAPP_SUPPORT_SETTINGS_KEY },
      create: {
        key: WHATSAPP_SUPPORT_SETTINGS_KEY,
        value: { supportUrl, social } as any,
      },
      update: {
        value: { supportUrl, social } as any,
      },
    });

    return { supportUrl, social };
  }

  /** Normalized social map from the stored JSON value — unset → null. */
  private readStoredSocialLinks(value: Prisma.JsonValue | null | undefined): SocialLinks {
    const social: SocialLinks = {};
    const storedSocial =
      value && typeof value === "object" && !Array.isArray(value)
        ? ((value as Record<string, unknown>).social ?? {})
        : {};

    for (const platform of SOCIAL_LINK_PLATFORMS) {
      const raw = (storedSocial as Record<string, unknown>)[platform];
      social[platform] = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    }
    return social;
  }

  /** Social links are optional — but when present they must be https:// URLs. */
  private normalizeSocialLinkUrl(
    platform: SocialLinkPlatformKey,
    raw: string | null | undefined,
  ): string | null {
    if (raw == null) return null;
    const trimmed = `${raw}`.trim();
    if (!trimmed) return null;

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException(
        `${platform} must be a valid absolute URL (e.g. https://instagram.com/101drivers), or leave it empty`,
      );
    }

    if (parsed.protocol !== "https:") {
      throw new BadRequestException(`${platform} must start with https://`);
    }

    return parsed.toString();
  }

  // ============================================================
  // QUOTE USAGE LIMITS — the daily budget for quote calculations
  // (the endpoints that trigger billed Google Maps API calls).
  // Read per request by QuoteUsageLimitService, so admin changes
  // take effect on the NEXT request — no restart, no redeploy.
  // Semantics + how to change the numbers: quote-usage-limits.ts
  // ============================================================
  async getQuoteUsageLimits(): Promise<QuoteUsageLimitsResponseDto> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: QUOTE_USAGE_LIMITS_KEY },
      select: { value: true },
    });

    // Missing/malformed row → code defaults. The damper works out of
    // the box and a broken row can never disable or tighten it silently.
    return normalizeQuoteUsageLimits(row?.value);
  }

  async updateQuoteUsageLimits(
    input: UpdateQuoteUsageLimitsBody,
  ): Promise<QuoteUsageLimitsResponseDto> {
    // Normalize the incoming body through the same validator used on
    // reads, so the stored row is always in the canonical shape.
    const value = normalizeQuoteUsageLimits(input);

    await this.prisma.appSetting.upsert({
      where: { key: QUOTE_USAGE_LIMITS_KEY },
      create: {
        key: QUOTE_USAGE_LIMITS_KEY,
        value: value as any,
      },
      update: {
        value: value as any,
      },
    });

    return value;
  }
}