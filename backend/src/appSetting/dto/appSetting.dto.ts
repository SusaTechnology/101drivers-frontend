import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from "class-validator";

// ── V3.1 referral role matrix ────────────────────────────────────────
// The SINGLE SOURCE OF TRUTH for "who can refer whom". Stored inside the
// referral program settings JSON (admin-tunable from the admin referral
// program page) and consumed by EVERYTHING: the public resolve endpoint
// (drives which signup buttons the /test-referral/:code invite page
// shows), the shared referral-code components (red "can't refer" message
// on the signup forms), and the apply endpoints themselves (hard
// server-side rejection, so hand-typed ?ref= URLs can't sneak through).
//
// Keys are ROLES, not account types: a customer referrer maps to the
// PERSONAL or BUSINESS row by their customerType; drivers always map to
// the DRIVER row.
export type ReferralReferrerRole = "DRIVER" | "PERSONAL" | "BUSINESS";
export type ReferralRoleMatrix = Record<
  ReferralReferrerRole,
  Record<ReferralReferrerRole, boolean>
>;

export class LandingPageSettingsResponseDto {
  @ApiProperty()
  fundraisingEnabled!: boolean;

  @ApiProperty()
  dealerLeadEnabled!: boolean;

  @ApiProperty()
  investorLeadEnabled!: boolean;

  @ApiPropertyOptional({ nullable: true })
  investorDeckTitle!: string | null;

  @ApiPropertyOptional({ nullable: true })
  investorDeckUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  investorDeckFilename!: string | null;

  @ApiPropertyOptional({ nullable: true })
  investorDeckUploadedAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  dealerLeadCtaTitle!: string | null;

  @ApiPropertyOptional({ nullable: true })
  dealerLeadCtaDescription!: string | null;

  @ApiPropertyOptional({ nullable: true })
  investorLeadCtaTitle!: string | null;

  @ApiPropertyOptional({ nullable: true })
  investorLeadCtaDescription!: string | null;
}

export class UpdateLandingPageSettingsBody {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  fundraisingEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  dealerLeadEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  investorLeadEnabled?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  investorDeckTitle?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUrl({ require_tld: false }, { message: "investorDeckUrl must be a valid URL" })
  investorDeckUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  investorDeckFilename?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  dealerLeadCtaTitle?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  dealerLeadCtaDescription?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  investorLeadCtaTitle?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  investorLeadCtaDescription?: string | null;
}

export class DeliverySettingsResponseDto {
  @ApiProperty()
  maximumRadiusMiles!: number;

  @ApiProperty()
  transitBufferMinutes!: number;

  /**
   * The close/cancel penalty fee in DOLLARS, applied to the customer when a
   * delivery in BOOKED/ACTIVE status is closed/cancelled after a driver has
   * committed (and paid out to the driver 100%). Default: 48.
   */
  @ApiProperty()
  closePenaltyFeeDollars!: number;
}

export class UpdateDeliverySettingsBody {
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  maximumRadiusMiles?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  transitBufferMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10000)
  closePenaltyFeeDollars?: number;
}

// ============================================================
// REFERRAL PROGRAM SETTINGS (admin-configurable, tiered model)
// ============================================================
// The driver referral program is admin-configurable. The referrer
// earns `referrerRewardAmount` for every `referralThreshold` of
// SUCCESSFUL referrals (tiered payout). The referred driver earns
// a one-shot `referredRewardAmount` when their own referral becomes
// successful (per-referral, not tiered).
//
// Defaults match the current advertised policy:
//   isActive=true, rewardTrigger=ON_DELIVERIES_COMPLETED,
//   requiredDeliveries=30, timeLimitMode=CALENDAR_RANGE (1 year),
//   referrerRewardAmount=150, referralThreshold=20,
//   referredGetsReward=true, referredRewardAmount=150
//
// These values are READ at applyReferral time and SNAPSHOT onto
// each new Referral row, so admin changes don't retroactively
// change pending referrals. The threshold + referrerRewardAmount
// are read LIVE at trigger time (because tiers are about counting,
// and the admin should be able to adjust incentives mid-program).
// ============================================================

/**
 * When does a referral "become successful"?
 * - ON_APPROVED: when admin moves the referred driver from
 *   PENDING_APPROVAL → APPROVED.
 * - ON_DELIVERIES_COMPLETED: when the referred driver completes
 *   `requiredDeliveries` deliveries.
 */
export enum ReferralRewardTrigger {
  ON_APPROVED = "ON_APPROVED",
  ON_DELIVERIES_COMPLETED = "ON_DELIVERIES_COMPLETED",
}

/**
 * Time window mode for the program.
 * - CALENDAR_RANGE: referrals must become successful within
 *   [windowStartDate, windowEndDate]. Referrals created outside
 *   this range are rejected at applyReferral time.
 * - FOREVER: no deadline; whenever the trigger eventually fires,
 *   payout happens.
 */
export enum ReferralTimeLimitMode {
  CALENDAR_RANGE = "CALENDAR_RANGE",
  FOREVER = "FOREVER",
}

/**
 * Payout model for the referral program.
 *
 * - TIERED (legacy): the referrer earns `referrerRewardAmount` for
 *   every `referralThreshold` SUCCESSFUL referrals. The referred
 *   driver earns a one-shot `referredRewardAmount` when their own
 *   referral becomes successful. Driver→Driver referrals only.
 *
 * - PER_DELIVERY (new): the referrer earns `perDeliveryReferrerAmountCents`
 *   for every paid delivery completed by the referred party. The
 *   referred party earns `perDeliveryReferredBonusCents` on the
 *   `perDeliveryBonusTriggerCount`-th paid delivery (e.g. $50 on the
 *   5th paid delivery). Works for Driver→Driver, Customer→Customer,
 *   Customer→Driver, Driver→Customer referrals.
 *
 * The payout model is snapshotted onto each Referral row at
 * applyReferral time, so admin changes don't retroactively change
 * pending referrals. The threshold + amounts are read LIVE at
 * trigger time so the admin can adjust incentives mid-program.
 */
export enum ReferralPayoutModelDto {
  TIERED = "TIERED",
  PER_DELIVERY = "PER_DELIVERY",
}

/**
 * The role of the referrer in a referral relationship. Determines
 * which side of the relationship earns what.
 *
 * - DRIVER: a driver referring another driver. Both the referrer
 *   and the referred driver earn driver-side rewards (paid via
 *   DriverPayout rows, settled through Stripe Connect).
 *
 * - CUSTOMER: a customer (dealer or private) referring another
 *   customer. The referrer earns a credit applied to their next
 *   invoice (ReferralCredit row, status=PENDING → APPLIED when
 *   the next Stripe invoice is created). The referred customer
 *   also earns a credit on their first paid delivery.
 */
export enum ReferralTypeDto {
  DRIVER = "DRIVER",
  CUSTOMER = "CUSTOMER",
}

export class ReferralProgramSettingsResponseDto {
  @ApiProperty({ description: "Master on/off switch for the referral program" })
  isActive!: boolean;

  @ApiProperty({
    description: "When does a referral become successful (trigger payout)",
    enum: ReferralRewardTrigger,
  })
  rewardTrigger!: ReferralRewardTrigger;

  @ApiProperty({
    description: "Required completed deliveries (only used when rewardTrigger = ON_DELIVERIES_COMPLETED)",
  })
  requiredDeliveries!: number;

  @ApiProperty({
    description: "Time window mode",
    enum: ReferralTimeLimitMode,
  })
  timeLimitMode!: ReferralTimeLimitMode;

  @ApiPropertyOptional({ nullable: true, description: "ISO date — program window start (used when CALENDAR_RANGE)" })
  windowStartDate!: string | null;

  @ApiPropertyOptional({ nullable: true, description: "ISO date — program window end (used when CALENDAR_RANGE)" })
  windowEndDate!: string | null;

  @ApiProperty({ description: "Reward amount in USD paid to the REFERRER per tier (every referralThreshold successful referrals)" })
  referrerRewardAmount!: number;

  @ApiProperty({ description: "Number of successful referrals required per tier (e.g. 20 = $150 per 20)" })
  referralThreshold!: number;

  @ApiProperty({ description: "Does the referred driver also get a one-shot reward?" })
  referredGetsReward!: boolean;

  @ApiPropertyOptional({ nullable: true, description: "One-shot reward amount in USD paid to the REFERRED driver when their referral becomes successful (null when referredGetsReward=false)" })
  referredRewardAmount!: number | null;

  // ── PER_DELIVERY model fields (Phase 2) ───────────────────────────
  @ApiProperty({
    description: "Payout model: TIERED (per N successful referrals) or PER_DELIVERY (per paid delivery)",
    enum: ReferralPayoutModelDto,
  })
  payoutModel!: ReferralPayoutModelDto;

  // ── V2 spec: separate per-delivery amounts by referrer type ──
  // Personal referrer: $5/delivery (500 cents)
  // Business referrer: $10/delivery (1000 cents)
  // Driver referrer: $5/delivery (500 cents)
  // The old single `perDeliveryReferrerAmountCents` is kept for backward
  // compat but commented out below — the trigger service uses these
  // type-specific fields instead.
  @ApiProperty({
    description: "PER_DELIVERY amount for PERSONAL customer referrers (cents). Default 500 ($5).",
    example: 500,
  })
  perDeliveryPersonalReferrerAmountCents!: number;

  @ApiProperty({
    description: "PER_DELIVERY amount for BUSINESS customer referrers (cents). Default 1000 ($10).",
    example: 1000,
  })
  perDeliveryBusinessReferrerAmountCents!: number;

  @ApiProperty({
    description: "PER_DELIVERY amount for DRIVER referrers (cents). Default 500 ($5).",
    example: 500,
  })
  perDeliveryDriverReferrerAmountCents!: number;

  // OLD: uniform per-delivery amount — kept for backward compat but
  // the trigger service now uses the type-specific fields above.
  // @ApiProperty({
  //   description: "When payoutModel=PER_DELIVERY, the referrer earns this amount (in cents) for every paid delivery completed by the referred party. Default 500 ($5).",
  //   example: 500,
  // })
  // perDeliveryReferrerAmountCents!: number;
  perDeliveryReferrerAmountCents!: number; // kept for backward compat — unused by V2 trigger

  @ApiProperty({
    description:
      "When payoutModel=PER_DELIVERY, the referred party earns this amount (in cents) as a one-shot bonus " +
      "on the perDeliveryBonusTriggerCount-th paid delivery. Default 5000 ($50).",
    example: 5000,
  })
  perDeliveryReferredBonusCents!: number;

  @ApiProperty({
    description:
      "When payoutModel=PER_DELIVERY, the referred party's bonus fires on this paid-delivery count. " +
      "Default 5 (the 5th paid delivery).",
    example: 5,
  })
  perDeliveryBonusTriggerCount!: number;

  // ── V3 spec: window + business/residential programs ──────────
  @ApiProperty({
    description:
      "DRIVER_REFERRAL payout window in days from the referred driver's signup. " +
      "The referrer's $50 fires only if the driver completes perDeliveryBonusTriggerCount " +
      "paid deliveries within this window; otherwise the referral expires unpaid. Default 30.",
    example: 30,
  })
  referralWindowDays!: number;

  @ApiProperty({
    description:
      "BUSINESS_REFERRAL: one-time amount in cents paid to the referrer when a referred " +
      "BUSINESS customer completes their first paid delivery. Default 1000 ($10).",
    example: 1000,
  })
  businessReferralAmountCents!: number;

  @ApiProperty({
    description:
      "RESIDENTIAL_REFERRAL: one-time amount in cents paid to the referrer when a referred " +
      "PERSONAL customer completes their first paid delivery. Default 500 ($5).",
    example: 500,
  })
  residentialReferralAmountCents!: number;

  @ApiProperty({
    description:
      "BUSINESS_REFERRAL rolling cap: max cents a referrer can earn from business referrals " +
      "in any trailing 30-day window. Default 30000 ($300). 0 disables the cap.",
    example: 30000,
  })
  businessReferralRollingCapCents!: number;

  @ApiProperty({
    description:
      "Whether customer referrals are enabled. When false, applyCustomerReferral rejects all " +
      "codes. Independent of the master isActive flag (which gates ALL referrals).",
  })
  customerReferralsEnabled!: boolean;

  @ApiProperty({
    description:
      "Whether driver referrals are enabled. When false, applyReferral (driver→driver) rejects all " +
      "codes. Independent of the master isActive flag (which gates ALL referrals).",
  })
  driverReferralsEnabled!: boolean;

  @ApiProperty({
    description:
      "V3.1: who can refer whom — matrix[referrerRole][referredRole] = allowed? " +
      "Roles are DRIVER | PERSONAL | BUSINESS (a customer referrer maps to PERSONAL/BUSINESS " +
      "by their customerType). Drives the invite-page signup buttons, the signup-form " +
      "validation messages, AND server-side apply rejection — edit from the admin page.",
  })
  referralRoleMatrix!: ReferralRoleMatrix;
}

export class UpdateReferralProgramSettingsBody {
  @ApiPropertyOptional({ description: "Master on/off switch" })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: "Trigger type", enum: ReferralRewardTrigger })
  @IsOptional()
  @IsEnum(ReferralRewardTrigger)
  rewardTrigger?: ReferralRewardTrigger;

  @ApiPropertyOptional({ description: "Required deliveries (>= 1, used when trigger = ON_DELIVERIES_COMPLETED)" })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  requiredDeliveries?: number;

  @ApiPropertyOptional({ description: "Time window mode", enum: ReferralTimeLimitMode })
  @IsOptional()
  @IsEnum(ReferralTimeLimitMode)
  timeLimitMode?: ReferralTimeLimitMode;

  @ApiPropertyOptional({ nullable: true, description: "ISO date — program window start (required when CALENDAR_RANGE)" })
  @IsOptional()
  @IsDateString()
  windowStartDate?: string | null;

  @ApiPropertyOptional({ nullable: true, description: "ISO date — program window end (required when CALENDAR_RANGE)" })
  @IsOptional()
  @IsDateString()
  windowEndDate?: string | null;

  @ApiPropertyOptional({ description: "Referrer reward per tier in USD (>= 0)" })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10000)
  referrerRewardAmount?: number;

  @ApiPropertyOptional({ description: "Successful referrals per tier (>= 1)" })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  referralThreshold?: number;

  @ApiPropertyOptional({ description: "Does the referred driver also get paid?" })
  @IsOptional()
  @IsBoolean()
  referredGetsReward?: boolean;

  @ApiPropertyOptional({ nullable: true, description: "Referred reward in USD (>= 0, null when referredGetsReward=false)" })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10000)
  referredRewardAmount?: number | null;

  // ── PER_DELIVERY model fields (Phase 2) ───────────────────────────
  @ApiPropertyOptional({ description: "Payout model (TIERED vs PER_DELIVERY)", enum: ReferralPayoutModelDto })
  @IsOptional()
  @IsEnum(ReferralPayoutModelDto)
  payoutModel?: ReferralPayoutModelDto;

  @ApiPropertyOptional({
    description: "PER_DELIVERY referrer amount in cents (>= 0). Default 500 ($5). OLD — kept for backward compat.",
    example: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  perDeliveryReferrerAmountCents?: number;

  // V2 spec: type-specific per-delivery amounts
  @ApiPropertyOptional({ description: "PER_DELIVERY amount for PERSONAL customer referrers (cents). Default 500 ($5).", example: 500 })
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000)
  perDeliveryPersonalReferrerAmountCents?: number;

  @ApiPropertyOptional({ description: "PER_DELIVERY amount for BUSINESS customer referrers (cents). Default 1000 ($10).", example: 1000 })
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000)
  perDeliveryBusinessReferrerAmountCents?: number;

  @ApiPropertyOptional({ description: "PER_DELIVERY amount for DRIVER referrers (cents). Default 500 ($5).", example: 500 })
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000)
  perDeliveryDriverReferrerAmountCents?: number;

  @ApiPropertyOptional({
    description: "PER_DELIVERY referred bonus in cents (>= 0). Default 5000 ($50).",
    example: 5000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  perDeliveryReferredBonusCents?: number;

  @ApiPropertyOptional({
    description: "PER_DELIVERY bonus trigger count (>= 1). The referred party's bonus fires on this paid-delivery count. Default 5.",
    example: 5,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  perDeliveryBonusTriggerCount?: number;

  // ── V3 spec: window + business/residential programs ──────────
  @ApiPropertyOptional({
    description: "DRIVER_REFERRAL payout window in days from the referred driver's signup (>= 1). Default 30.",
    example: 30,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  referralWindowDays?: number;

  @ApiPropertyOptional({
    description: "BUSINESS_REFERRAL one-time amount in cents (>= 0) paid on the referred business customer's first paid delivery. Default 1000 ($10).",
    example: 1000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  businessReferralAmountCents?: number;

  @ApiPropertyOptional({
    description: "RESIDENTIAL_REFERRAL one-time amount in cents (>= 0) paid on the referred personal customer's first paid delivery. Default 500 ($5).",
    example: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  residentialReferralAmountCents?: number;

  @ApiPropertyOptional({
    description: "BUSINESS_REFERRAL rolling 30-day cap in cents per referrer (>= 0; 0 disables). Default 30000 ($300).",
    example: 30000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  businessReferralRollingCapCents?: number;

  @ApiPropertyOptional({ description: "Enable customer (dealer/private) referrals independently of driver referrals." })
  @IsOptional()
  @IsBoolean()
  customerReferralsEnabled?: boolean;

  @ApiPropertyOptional({ description: "Enable driver→driver referrals independently of customer referrals." })
  @IsOptional()
  @IsBoolean()
  driverReferralsEnabled?: boolean;

  @ApiPropertyOptional({
    description:
      "V3.1: full or partial matrix — matrix[referrerRole][referredRole] = allowed?. " +
      "Missing roles/cells fall back to the current stored values (or defaults). " +
      "Edit from the admin referral program page.",
  })
  @IsOptional()
  @IsObject()
  referralRoleMatrix?: Partial<ReferralRoleMatrix>;
}
// ── WhatsApp support link + social media profiles ────────────────────
// supportUrl backs EVERY "Message us on WhatsApp" button in the app (help
// center, support flows, urgent callouts) AND the WhatsApp deep link in the
// customer delivery emails — the base link is stored here in AppSetting
// under WHATSAPP_SUPPORT_SETTINGS so operations can rotate it from the
// Config Hub without a frontend redeploy. The email flow appends the
// pre-filled question message (pickup address included) at send time.
// `social` holds the company's public social media profile links. All
// platforms are OPTIONAL — unset ones stay null and are simply omitted
// everywhere they'd render (email footer, future site sections).
// Read publicly by the frontend via GET /api/appSettings/public/whatsapp-support.
export const SOCIAL_LINK_PLATFORMS = [
  "instagram",
  "facebook",
  "x",
  "youtube",
  "linkedin",
  "tiktok",
  "threads",
  "pinterest",
  "medium",
  "substack",
  "yelp",
] as const;

export type SocialLinkPlatformKey = (typeof SOCIAL_LINK_PLATFORMS)[number];

/** The platform set every American company is expected to have — all optional. */
export type SocialLinks = Partial<
  Record<SocialLinkPlatformKey, string | null>
>;

export class SocialLinksDto {
  @ApiPropertyOptional({ example: "https://instagram.com/101drivers" })
  @IsOptional()
  @IsString()
  instagram?: string | null;

  @ApiPropertyOptional({ example: "https://facebook.com/101drivers" })
  @IsOptional()
  @IsString()
  facebook?: string | null;

  @ApiPropertyOptional({ example: "https://x.com/101drivers" })
  @IsOptional()
  @IsString()
  x?: string | null;

  @ApiPropertyOptional({ example: "https://youtube.com/@101drivers" })
  @IsOptional()
  @IsString()
  youtube?: string | null;

  @ApiPropertyOptional({ example: "https://linkedin.com/company/101drivers" })
  @IsOptional()
  @IsString()
  linkedin?: string | null;

  @ApiPropertyOptional({ example: "https://tiktok.com/@101drivers" })
  @IsOptional()
  @IsString()
  tiktok?: string | null;

  @ApiPropertyOptional({ example: "https://threads.net/@101drivers" })
  @IsOptional()
  @IsString()
  threads?: string | null;

  @ApiPropertyOptional({ example: "https://pinterest.com/101drivers" })
  @IsOptional()
  @IsString()
  pinterest?: string | null;

  @ApiPropertyOptional({ example: "https://medium.com/@101drivers" })
  @IsOptional()
  @IsString()
  medium?: string | null;

  @ApiPropertyOptional({ example: "https://101drivers.substack.com" })
  @IsOptional()
  @IsString()
  substack?: string | null;

  @ApiPropertyOptional({ example: "https://yelp.com/biz/101-drivers" })
  @IsOptional()
  @IsString()
  yelp?: string | null;
}

export class WhatsappSupportSettingsResponseDto {
  @ApiProperty({ example: "https://wa.me/message/YQXTDFV6STKUP1" })
  supportUrl!: string;

  @ApiProperty({ type: SocialLinksDto })
  social!: SocialLinks;
}

export class UpdateWhatsappSupportSettingsBody {
  @ApiProperty({ example: "https://wa.me/message/YQXTDFV6STKUP1" })
  @IsString()
  @IsUrl(
    { require_tld: false, protocols: ["https"] },
    { message: "supportUrl must be a valid https:// URL" },
  )
  @MaxLength(500)
  supportUrl!: string;

  // Partial by design: omitted keys keep their stored values, empty
  // strings / nulls clear the platform. Every value is re-validated in
  // the service (must be a https:// URL when non-empty).
  @ApiPropertyOptional({ type: SocialLinksDto })
  @IsOptional()
  @IsObject()
  social?: SocialLinks;
}

// ============================================================
// QUOTE USAGE LIMITS (daily budget for quote calculations)
// ============================================================
// The single source for the numbers and their semantics is
// src/appSetting/quote-usage-limits.ts — these DTOs only shape the
// admin API. A limit of 0 blocks that class entirely; `enabled:false`
// is the kill switch that turns limiting fully off. Drivers and admins
// are always exempt regardless of these values.
export class QuoteUsageLimitsResponseDto {
  @ApiProperty({ example: true })
  enabled!: boolean;

  @ApiProperty({ example: 3 })
  guestDailyLimit!: number;

  @ApiProperty({ example: 10 })
  privateCustomerDailyLimit!: number;

  @ApiProperty({ example: 40 })
  businessCustomerDailyLimit!: number;
}

export class UpdateQuoteUsageLimitsBody {
  @ApiProperty({ example: true })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ example: 3 })
  @IsInt()
  @Min(0)
  @Max(100000)
  guestDailyLimit!: number;

  @ApiProperty({ example: 10 })
  @IsInt()
  @Min(0)
  @Max(100000)
  privateCustomerDailyLimit!: number;

  @ApiProperty({ example: 40 })
  @IsInt()
  @Min(0)
  @Max(100000)
  businessCustomerDailyLimit!: number;
}

// ============================================================
// PAYOUT SETTINGS (admin-configurable driver payout cadence)
// ============================================================
// Weekly sweep is THE payout rail — drivers see their eligible balance
// grow in the wallet and the cron sweeps it to Stripe Connect. Defaults
// (and the full design contract) live in payout-settings.ts:
//   weeklyCron="0 6 * * 1" (Monday 06:00), weeklyTimezone="America/Los_Angeles",
//   minimumWeeklyPayoutDollars=0.5 (Stripe transfer minimum),
//   autoTransferOnCompletion=false (pay-and-forget rail off),
//   driverCashoutEnabled=false (manual cash-out off).
// NOTE: weeklyCron/weeklyTimezone take effect after the next API restart;
// the other fields apply immediately.
export class PayoutSettingsResponseDto {
  @ApiProperty()
  weeklyCron!: string;

  @ApiProperty()
  weeklyTimezone!: string;

  @ApiProperty()
  minimumWeeklyPayoutDollars!: number;

  @ApiProperty()
  autoTransferOnCompletion!: boolean;

  @ApiProperty()
  driverCashoutEnabled!: boolean;
}

export class UpdatePayoutSettingsBody {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  weeklyCron?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  weeklyTimezone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0.5)
  @Max(100000)
  minimumWeeklyPayoutDollars?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  autoTransferOnCompletion?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  driverCashoutEnabled?: boolean;
}
export class DriverFeedSuggestionSettingsResponseDto {
  /** Suggested "Show me jobs that pay at least $___" placeholder value. */
  @ApiProperty({ example: 30 })
  suggestedMinPayout!: number;
}

export class UpdateDriverFeedSuggestionSettingsBody {
  @ApiProperty({ example: 30 })
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(1000)
  suggestedMinPayout!: number;
}
