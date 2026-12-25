import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { parseEnumList } from "../common/enum-list.util";
import {
  AdminAuditLog as PrismaAdminAuditLog,
  Customer as PrismaCustomer,
  DeliveryAssignment as PrismaDeliveryAssignment,
  DeliveryCompliance as PrismaDeliveryCompliance,
  DeliveryEvidence as PrismaDeliveryEvidence,
  DeliveryRating as PrismaDeliveryRating,
  DeliveryRequest as PrismaDeliveryRequest,
  DeliveryStatusHistory as PrismaDeliveryStatusHistory,
  DisputeCase as PrismaDisputeCase,
  EnumDeliveryRequestStatus,
  EnumDeliveryStatusHistoryActorRole,
  EnumDeliveryStatusHistoryActorType,
  EvidenceExport as PrismaEvidenceExport,
  NotificationEvent as PrismaNotificationEvent,
  Payment as PrismaPayment,
  DriverPayout as PrismaDriverPayout,
  Prisma,
  Quote as PrismaQuote,
  ScheduleChangeRequest as PrismaScheduleChangeRequest,
  Tip as PrismaTip,
  TrackingSession as PrismaTrackingSession,
  User as PrismaUser,
} from "@prisma/client";

import { PrismaService } from "../prisma/prisma.service";
import { AnalyticsService } from "../analytics/analytics.service";
import { OpsNotificationService } from "../common/mail/ops-notification.service";
import { DeliveryRequestServiceBase } from "./base/deliveryRequest.service.base";
import { ServiceAreaService } from "../geo/service-area.service";
import { DeliveryRequestDomain } from "../domain/deliveryRequest/deliveryRequest.domain";
import { DeliveryRequestPolicyService } from "../domain/deliveryRequest/deliveryRequestPolicy.service";

import {
  CreateDeliveryFromQuoteInput,
  CreateDeliveryDraftFromQuoteInput,
  CreateIndividualDeliveryFromQuoteInput,
  CreateIndividualDeliveryDraftFromQuoteInput,
  CreateIndividualDeliveryFromQuoteResult,
  CreateQuotePreviewInput,
  DeliveryRequestOrchestratorService,
  PromoteDraftToDeliveryInput,
  SchedulePreviewInput,
  SchedulePreviewResult,

} from "../delivery-logistics/delivery-request-orchestrator.service";
import { DeliveryLifecycleService } from "../delivery-logistics/delivery-lifecycle.service";

import {
  DriverFeedItem,
  DriverJobFeedResult,
  DriverJobFeedService,
} from "../delivery-logistics/driver-job-feed.service";

import { DeliveryComplianceEngine } from "../domain/deliveryCompliance/deliveryCompliance.engine";
import { DeliveryCancellationEngine } from "../domain/deliveryRequest/deliveryCancellation.engine";
import { AdminDeliveryEngine } from "../domain/deliveryRequest/adminDelivery.engine";
import { PaymentPayoutEngine } from "../domain/deliveryRequest/paymentPayout.engine";
import { stripEmptyObjectsDeep } from "../domain/common/policy/utils/stripEmptyObjectsDeep.util";
import { SchedulePreviewBody, SchedulePreviewResponseBody } from "./dto/deliveryRequestLogistics.dto";
import { SchedulingPolicyEngine } from "src/domain/schedulingPolicy/schedulingPolicy.engine";

@Injectable()
export class DeliveryRequestService extends DeliveryRequestServiceBase {
constructor(
  protected readonly prisma: PrismaService,
  private readonly domain: DeliveryRequestDomain,
  private readonly policy: DeliveryRequestPolicyService,
  private readonly orchestrator: DeliveryRequestOrchestratorService,
  private readonly driverJobFeedService: DriverJobFeedService,
  private readonly lifecycleService: DeliveryLifecycleService,
  private readonly deliveryComplianceEngine: DeliveryComplianceEngine,
  private readonly deliveryCancellationEngine: DeliveryCancellationEngine,
  private readonly adminDeliveryEngine: AdminDeliveryEngine,
  private readonly paymentPayoutEngine: PaymentPayoutEngine,
  private readonly schedulingPolicyEngine: SchedulingPolicyEngine,
  // Product analytics (Task 72) — DELIVERY_CREATED events at the ONE
  // choke point every creation path funnels through. recordSafe never
  // throws; a ledger failure can never fail a creation.
  private readonly analytics: AnalyticsService,

  // Ops notifications (new delivery requests → info@+sisu@). Optional so
  // test harnesses that build this service manually keep working;
  // MailModule provides it in production. All notify* methods are
  // fire-and-forget and never throw.
  @Optional() @Inject(OpsNotificationService)
  private readonly opsNotifications?: OpsNotificationService,

  // Optional so test harnesses that build this service without
  // GeoModule keep working; deliveryRequest.module imports GeoModule
  // so production always provides it. When absent the gate fails
  // OPEN (no check runs) — same contract as the quote-preview gate.
  @Optional() @Inject(ServiceAreaService)
  private readonly serviceAreaService?: ServiceAreaService,
) {
  super(prisma);
}
  async count(
    args: Omit<Prisma.DeliveryRequestCountArgs, "select"> = {}
  ): Promise<number> {
    return this.prisma.deliveryRequest.count(args);
  }

  async deliveryRequests(
    args: Prisma.DeliveryRequestFindManyArgs
  ): Promise<any[]> {
    return this.domain.findMany(args);
  }

  async deliveryRequest(
    args: Prisma.DeliveryRequestFindUniqueArgs
  ): Promise<any | null> {
    return this.domain.findUnique(args.where, args.select);
  }

async createDeliveryRequest(
  args: Prisma.DeliveryRequestCreateArgs
): Promise<any> {
  const normalizedData = stripEmptyObjectsDeep(
    this.normalizeCreateData(args.data)
  ) as Prisma.DeliveryRequestCreateArgs["data"];

  // ── Service-area gate (pickup only) — see validatePickupLocation.
  await this.enforcePickupServiceAreaOnCreate(normalizedData as any);

  await this.policy.beforeCreate(this.prisma as any, normalizedData);

  const created = await this.prisma.deliveryRequest.create({
    ...args,
    data: normalizedData,
  });

  // Ops notification — instant email to info@/sisu@ for every new
  // delivery request born through the generic create (admin/legacy
  // paths). Drafts are not new requests — skip them. Fire-and-forget.
  const createdStatus = String((created as any)?.status ?? "").toUpperCase();
  if (createdStatus && createdStatus !== "DRAFT") {
    void this.opsNotifications?.notifyNewDeliveryRequest({
      deliveryId: (created as any).id,
      status: createdStatus,
      pickup: (created as any).pickupAddress ?? null,
      dropoff: (created as any).dropoffAddress ?? null,
      pickupWindowStart: (created as any).pickupWindowStart ?? null,
      dropoffWindowStart: (created as any).dropoffWindowStart ?? null,
      customerId: (created as any).customerId ?? null,
    });
  }

  return this.domain.findUnique({ id: created.id });
}

async updateDeliveryRequest(
  args: Prisma.DeliveryRequestUpdateArgs
): Promise<any> {
  const normalizedData = stripEmptyObjectsDeep(
    this.normalizeUpdateData(args.data)
  ) as Prisma.DeliveryRequestUpdateArgs["data"];

  // ── Service-area gate (pickup only) — fires only when the update
  // moves the pickup or brings a DRAFT/EXPIRED request back to life;
  // driver bookings and every status change after that never check.
  await this.enforcePickupServiceAreaOnUpdate(
    normalizedData as any,
    args.where
  );

  await this.policy.beforeUpdate(
    this.prisma as any,
    (args.where as any)?.id,
    normalizedData
  );

  const updated = await this.prisma.deliveryRequest.update({
    ...args,
    data: normalizedData,
  });

  return this.domain.findUnique({ id: updated.id });
}

  async deleteDeliveryRequest(
    args: Prisma.DeliveryRequestDeleteArgs
  ): Promise<PrismaDeliveryRequest> {
    await this.policy.beforeDelete(this.prisma as any, (args.where as any)?.id);
    return this.prisma.deliveryRequest.delete(args);
  }

async createQuotePreview(input: CreateQuotePreviewInput): Promise<any> {
  return this.orchestrator.createQuotePreview({
    pickupAddress: this.trimRequiredString(input.pickupAddress),
    dropoffAddress: this.trimRequiredString(input.dropoffAddress),
    serviceType: input.serviceType,
    customerId: input.customerId ?? null,
    deliveryType: input.deliveryType ?? null,
  });
}



  async createDeliveryFromAcceptedQuote(
    input: CreateDeliveryFromQuoteInput
  ): Promise<any> {
    const created = await this.orchestrator.createDeliveryFromAcceptedQuote({
      ...input,
      licensePlate: this.trimRequiredString(input.licensePlate),
      vehicleColor: this.trimRequiredString(input.vehicleColor),
      vehicleMake: this.trimOptionalString(input.vehicleMake) ?? null,
      vehicleModel: this.trimOptionalString(input.vehicleModel) ?? null,
      vinVerificationCode: this.trimRequiredString(input.vinVerificationCode),
      recipientName: this.trimOptionalString(input.recipientName) ?? null,
      recipientEmail: this.normalizeOptionalEmail(input.recipientEmail) ?? null,
      recipientPhone: this.trimOptionalString(input.recipientPhone) ?? null,
    });

    const delivery = await this.domain.findUnique({ id: created.id });

    // Product analytics: dealer delivery created (Task 72).
    this.analytics.recordSafe({
      type: "DELIVERY_CREATED",
      metadata: {
        deliveryId: created.id,
        status: (delivery as any)?.status ?? null,
        source: "dealer",
        customerId: (delivery as any)?.customerId ?? null,
      },
    });

    // Ops notification — instant email to info@/sisu@ for every new
    // delivery request. Fire-and-forget: never blocks, never fails.
    void this.opsNotifications?.notifyNewDeliveryRequest({
      deliveryId: created.id,
      status: (delivery as any)?.status ?? null,
      pickup: (delivery as any)?.pickupAddress ?? null,
      dropoff: (delivery as any)?.dropoffAddress ?? null,
      pickupWindowStart: (delivery as any)?.pickupWindowStart ?? null,
      dropoffWindowStart: (delivery as any)?.dropoffWindowStart ?? null,
      customerId: (delivery as any)?.customerId ?? null,
    });

    return delivery;
  }

  async promoteDraftToDelivery(
    input: PromoteDraftToDeliveryInput
  ): Promise<any> {
    const promoted = await this.orchestrator.promoteDraftToDelivery({
      ...input,
      licensePlate: this.trimRequiredString(input.licensePlate),
      vehicleColor: this.trimRequiredString(input.vehicleColor),
      vehicleMake: this.trimOptionalString(input.vehicleMake) ?? null,
      vehicleModel: this.trimOptionalString(input.vehicleModel) ?? null,
      vinVerificationCode: this.trimRequiredString(input.vinVerificationCode),
      recipientName: this.trimOptionalString(input.recipientName) ?? null,
      recipientEmail: this.normalizeOptionalEmail(input.recipientEmail) ?? null,
      recipientPhone: this.trimOptionalString(input.recipientPhone) ?? null,
    });

    const delivery = await this.domain.findUnique({ id: promoted.id });

    // Product analytics: dealer draft promoted to a real delivery (Task 72).
    this.analytics.recordSafe({
      type: "DELIVERY_CREATED",
      metadata: {
        deliveryId: promoted.id,
        status: (delivery as any)?.status ?? null,
        source: "draft-promotion",
        customerId: (delivery as any)?.customerId ?? null,
      },
    });

    // Ops notification — instant email to info@/sisu@ for every new
    // delivery request (draft promotion = the moment it becomes one).
    // Fire-and-forget: never blocks, never fails.
    void this.opsNotifications?.notifyNewDeliveryRequest({
      deliveryId: promoted.id,
      status: (delivery as any)?.status ?? null,
      pickup: (delivery as any)?.pickupAddress ?? null,
      dropoff: (delivery as any)?.dropoffAddress ?? null,
      pickupWindowStart: (delivery as any)?.pickupWindowStart ?? null,
      dropoffWindowStart: (delivery as any)?.dropoffWindowStart ?? null,
      customerId: (delivery as any)?.customerId ?? null,
    });

    return delivery;
  }

  async createIndividualDeliveryFromAcceptedQuote(
    input: CreateIndividualDeliveryFromQuoteInput
  ): Promise<CreateIndividualDeliveryFromQuoteResult> {
    const result =
      await this.orchestrator.createIndividualDeliveryFromAcceptedQuote({
        customerId: input.customerId ?? null,
        customerEmail: this.normalizeOptionalEmail(input.customerEmail) ?? null,
        customerName: this.trimOptionalString(input.customerName) ?? null,
        customerPhone: this.trimOptionalString(input.customerPhone) ?? null,
        otp:
          this.trimOptionalString(input.otp) ?? null,
        password: input.password ?? null,

        quoteId: input.quoteId,
        serviceType: input.serviceType,

        savedVehicleId: input.savedVehicleId ?? null,
        saveVehicleForFuture: input.saveVehicleForFuture === true,

        pickupWindowStart: input.pickupWindowStart ?? null,
        pickupWindowEnd: input.pickupWindowEnd ?? null,
        dropoffWindowStart: input.dropoffWindowStart ?? null,
        dropoffWindowEnd: input.dropoffWindowEnd ?? null,

        licensePlate: this.trimRequiredString(input.licensePlate),
        vehicleColor: this.trimRequiredString(input.vehicleColor),
        vehicleMake: this.trimOptionalString(input.vehicleMake) ?? null,
        vehicleModel: this.trimOptionalString(input.vehicleModel) ?? null,
        vinVerificationCode: this.trimRequiredString(input.vinVerificationCode),

        recipientName: this.trimOptionalString(input.recipientName) ?? null,
        recipientEmail:
          this.normalizeOptionalEmail(input.recipientEmail) ?? null,
        recipientPhone: this.trimOptionalString(input.recipientPhone) ?? null,
        specialInstructions:
          this.trimOptionalString(input.specialInstructions) ?? null,

        afterHours: input.afterHours === true,
        isUrgent: input.isUrgent === true,

        // Forward the vehicle standards attestation flag through to the
        // orchestrator, which stamps both the flag and the timestamp.
        vehicleStandardsConfirmed:
          input.vehicleStandardsConfirmed === true ? true : null,
      });

    if (result.action !== "CREATED") {
      return result;
    }

    const delivery = await this.domain.findUnique({ id: result.deliveryId });

    // Product analytics: individual (anonymous funnel) delivery created
    // (Task 72). Fires only on action === "CREATED" (guarded above).
    this.analytics.recordSafe({
      type: "DELIVERY_CREATED",
      metadata: {
        deliveryId: result.deliveryId,
        status: (delivery as any)?.status ?? null,
        source: "individual",
        customerId: (delivery as any)?.customerId ?? null,
      },
    });

    // Ops notification — instant email to info@/sisu@ for every new
    // delivery request (individual funnel). Fire-and-forget.
    void this.opsNotifications?.notifyNewDeliveryRequest({
      deliveryId: result.deliveryId,
      status: (delivery as any)?.status ?? null,
      pickup: (delivery as any)?.pickupAddress ?? null,
      dropoff: (delivery as any)?.dropoffAddress ?? null,
      pickupWindowStart: (delivery as any)?.pickupWindowStart ?? null,
      dropoffWindowStart: (delivery as any)?.dropoffWindowStart ?? null,
      customerId: (delivery as any)?.customerId ?? null,
      customerName: input.customerName ?? null,
    });

    return {
      action: "CREATED",
      deliveryId: result.deliveryId,
      delivery,
    };
  }

async getDriverJobFeed(input: {
  driverId: string;
  limit?: number;
  cursor?: string | null;
  urgentOnly?: boolean;
  serviceType?: string | null;
  search?: string | null;
  radiusMiles?: number | null;
  datePreset?: "ALL" | "TODAY" | "TOMORROW" | "THIS_WEEK" | null;
  sortBy?: "BEST_MATCH" | "SOONEST" | "NEAREST" | "NEWEST" | "HIGHEST_PAY" | null;
}): Promise<DriverJobFeedResult> {
  return this.driverJobFeedService.getDriverJobFeed({
    driverId: input.driverId,
    limit: input.limit,
    cursor: input.cursor ?? null,
    urgentOnly: input.urgentOnly === true,
    serviceType: this.trimOptionalString(input.serviceType) ?? null,
    search: this.trimOptionalString(input.search) ?? null,
    radiusMiles:
      typeof input.radiusMiles === "number" ? input.radiusMiles : null,
    datePreset: input.datePreset ?? "ALL",
    sortBy: input.sortBy ?? "BEST_MATCH",
  });
}

async getDriverJobDetail(input: {
  driverId: string;
  deliveryId: string;
}): Promise<DriverFeedItem | null> {
  return this.driverJobFeedService.getDriverJobDetail({
    driverId: input.driverId,
    deliveryId: input.deliveryId,
  });
}

async getDriverActiveDelivery(driverId: string): Promise<any> {
  return this.driverJobFeedService.getActiveDeliveryForDriver(driverId);
}

  async bookDelivery(input: {
    deliveryId: string;
    driverId: string;
    bookedByUserId?: string | null;
    reason?: string | null;
    driverLat?: number | null;
    driverLng?: number | null;
  }): Promise<any> {
    await this.lifecycleService.bookDelivery({
      deliveryId: input.deliveryId,
      driverId: input.driverId,
      bookedByUserId: input.bookedByUserId ?? null,
      reason: this.trimOptionalString(input.reason) ?? null,
      driverLat: input.driverLat ?? null,
      driverLng: input.driverLng ?? null,
    });

    return this.domain.findUnique({ id: input.deliveryId });
  }

  async transitionDeliveryStatus(input: {
    deliveryId: string;
    toStatus: EnumDeliveryRequestStatus;
    actorUserId?: string | null;
    actorRole?: EnumDeliveryStatusHistoryActorRole | null;
    actorType?: EnumDeliveryStatusHistoryActorType;
    note?: string | null;
  }): Promise<any> {
    await this.lifecycleService.transitionStatus(
      input.deliveryId,
      input.toStatus,
      {
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? null,
        actorType: input.actorType ?? EnumDeliveryStatusHistoryActorType.USER,
        note: this.trimOptionalString(input.note) ?? null,
      }
    );

    return this.domain.findUnique({ id: input.deliveryId });
  }
async startTrip(input: {
  deliveryId: string;
  driverId: string;
  actorUserId?: string | null;
  actorRole?: EnumDeliveryStatusHistoryActorRole | null;
}): Promise<any> {
  await this.lifecycleService.startTrip({
    deliveryId: input.deliveryId,
    driverId: input.driverId,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async checkPickupProximity(input: {
  deliveryId: string;
  driverLat: number;
  driverLng: number;
}): Promise<{ withinRadius: boolean; distanceMeters: number }> {
  return this.lifecycleService.checkPickupProximity({
    deliveryId: input.deliveryId,
    driverLat: input.driverLat,
    driverLng: input.driverLng,
  });
}

async verifyPickupPin(input: {
  deliveryId: string;
  pin: string;
}): Promise<{ valid: boolean }> {
  return this.lifecycleService.verifyPickupPin({
    deliveryId: input.deliveryId,
    pin: input.pin,
  });
}

async verifyVin(input: {
  deliveryId: string;
  vin: string;
}): Promise<{ valid: boolean }> {
  return this.lifecycleService.verifyVin({
    deliveryId: input.deliveryId,
    vin: input.vin,
  });
}

async completeTrip(input: {
  deliveryId: string;
  driverId: string;
  actorUserId?: string | null;
  actorRole?: EnumDeliveryStatusHistoryActorRole | null;
}): Promise<any> {
  await this.lifecycleService.completeTrip({
    deliveryId: input.deliveryId,
    driverId: input.driverId,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

  async findAssignments(
    parentId: string,
    args: Prisma.DeliveryAssignmentFindManyArgs
  ): Promise<PrismaDeliveryAssignment[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .assignments(args);
  }

  async findAudits(
    parentId: string,
    args: Prisma.AdminAuditLogFindManyArgs
  ): Promise<PrismaAdminAuditLog[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .audits(args);
  }

  async findEvidence(
    parentId: string,
    args: Prisma.DeliveryEvidenceFindManyArgs
  ): Promise<PrismaDeliveryEvidence[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .evidence(args);
  }

  async findEvidenceExports(
    parentId: string,
    args: Prisma.EvidenceExportFindManyArgs
  ): Promise<PrismaEvidenceExport[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .evidenceExports(args);
  }

  async findNotifications(
    parentId: string,
    args: Prisma.NotificationEventFindManyArgs
  ): Promise<PrismaNotificationEvent[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .notifications(args);
  }

  async findResubmissions(
    parentId: string,
    args: Prisma.DeliveryRequestFindManyArgs
  ): Promise<PrismaDeliveryRequest[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .resubmissions(args);
  }

  async findScheduleChanges(
    parentId: string,
    args: Prisma.ScheduleChangeRequestFindManyArgs
  ): Promise<PrismaScheduleChangeRequest[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .scheduleChanges(args);
  }

  async findStatusHistory(
    parentId: string,
    args: Prisma.DeliveryStatusHistoryFindManyArgs
  ): Promise<PrismaDeliveryStatusHistory[]> {
    return this.prisma.deliveryRequest
      .findUniqueOrThrow({ where: { id: parentId } })
      .statusHistory(args);
  }

  async getCompliance(parentId: string): Promise<PrismaDeliveryCompliance | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .compliance();
  }

  async getCreatedBy(parentId: string): Promise<PrismaUser | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .createdBy();
  }

  async getCustomer(parentId: string): Promise<PrismaCustomer | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .customer();
  }

  async getDispute(parentId: string): Promise<PrismaDisputeCase | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .dispute();
  }

  async getPayment(parentId: string): Promise<PrismaPayment | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .payment();
  }

  async getPayout(parentId: string): Promise<PrismaDriverPayout | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .payout();
  }

  async getQuote(parentId: string): Promise<PrismaQuote | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .quote();
  }

  async getRating(parentId: string): Promise<PrismaDeliveryRating | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .rating();
  }

  async getResubmittedFrom(
    parentId: string
  ): Promise<PrismaDeliveryRequest | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .resubmittedFrom();
  }

  async getTip(parentId: string): Promise<PrismaTip | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .tip();
  }

  async getTrackingSession(parentId: string): Promise<PrismaTrackingSession | null> {
    return this.prisma.deliveryRequest
      .findUnique({ where: { id: parentId } })
      .trackingSession();
  }

  private normalizeCreateData(
    data: Prisma.DeliveryRequestCreateArgs["data"]
  ): Prisma.DeliveryRequestCreateArgs["data"] {
    const normalized: any = { ...data };

    normalized.pickupAddress = this.trimRequiredString(normalized.pickupAddress);
    normalized.dropoffAddress = this.trimRequiredString(
      normalized.dropoffAddress
    );
    normalized.licensePlate = this.trimRequiredString(normalized.licensePlate);
    normalized.vehicleColor = this.trimRequiredString(normalized.vehicleColor);
    normalized.vinVerificationCode = this.trimRequiredString(
      normalized.vinVerificationCode
    );

    normalized.pickupPlaceId = this.trimOptionalString(normalized.pickupPlaceId);
    normalized.dropoffPlaceId = this.trimOptionalString(
      normalized.dropoffPlaceId
    );
    normalized.pickupState = this.normalizeOptionalState(normalized.pickupState);
    normalized.dropoffState = this.normalizeOptionalState(
      normalized.dropoffState
    );

    normalized.vehicleMake = this.trimOptionalString(normalized.vehicleMake);
    normalized.vehicleModel = this.trimOptionalString(normalized.vehicleModel);

    normalized.recipientName = this.trimOptionalString(normalized.recipientName);
    normalized.recipientEmail = this.normalizeOptionalEmail(
      normalized.recipientEmail
    );
    normalized.recipientPhone = this.trimOptionalString(
      normalized.recipientPhone
    );

    normalized.trackingShareToken = this.trimOptionalString(
      normalized.trackingShareToken
    );

    return normalized;
  }

  private normalizeUpdateData(
    data: Prisma.DeliveryRequestUpdateArgs["data"]
  ): Prisma.DeliveryRequestUpdateArgs["data"] {
    const normalized: any = { ...data };

    this.normalizeUpdateStringField(normalized, "pickupAddress", false);
    this.normalizeUpdateStringField(normalized, "dropoffAddress", false);
    this.normalizeUpdateStringField(normalized, "licensePlate", false);
    this.normalizeUpdateStringField(normalized, "vehicleColor", false);
    this.normalizeUpdateStringField(normalized, "vinVerificationCode", false);

    this.normalizeUpdateStringField(normalized, "pickupPlaceId", true);
    this.normalizeUpdateStringField(normalized, "dropoffPlaceId", true);
    this.normalizeUpdateStateField(normalized, "pickupState");
    this.normalizeUpdateStateField(normalized, "dropoffState");

    this.normalizeUpdateStringField(normalized, "vehicleMake", true);
    this.normalizeUpdateStringField(normalized, "vehicleModel", true);

    this.normalizeUpdateStringField(normalized, "recipientName", true);
    this.normalizeUpdateEmailField(normalized, "recipientEmail");
    this.normalizeUpdateStringField(normalized, "recipientPhone", true);

    this.normalizeUpdateStringField(normalized, "trackingShareToken", true);

    // Convert scalar foreign-key fields to relation { connect: { id } } form.
    // Prisma's update operation does NOT accept scalar FK fields (e.g.
    // `customerId`, `quoteId`) on models that define relations via
    // @relation(fields: [...]) — it only accepts the nested relation object
    // form (e.g. `customer: { connect: { id } }`).
    //
    // This is a DEFENSE-IN-DEPTH measure at the service layer. Callers that
    // already strip/convert these fields (e.g. the overridden REST controller)
    // are unaffected because the scalar FKs won't be present. Callers that
    // pass scalar FKs directly (base REST controller, base GraphQL resolver,
    // or internal service calls) are protected here.
    //
    // Note: the policy hook (beforeUpdate) runs AFTER this normalization and
    // reads `data.customer.connect.id` via resolveIncomingRelationId, so it
    // still validates relation changes correctly.
    this.normalizeUpdateRelationField(normalized, "customerId", "customer", false);
    this.normalizeUpdateRelationField(normalized, "createdByUserId", "createdBy", true);
    this.normalizeUpdateRelationField(normalized, "quoteId", "quote", true);
    this.normalizeUpdateRelationField(normalized, "resubmittedFromId", "resubmittedFrom", true);

    // Strip form-only fields that have NO DeliveryRequest column. If any of
    // these reach prisma.deliveryRequest.update() the query engine throws
    // PrismaClientValidationError → unhandled → HTTP 500 "Internal server
    // error" (the update-draft bug from the dealer-review-delivery page).
    // The REST controller's updateDeliveryRequest already destructures these
    // out — this is DEFENSE-IN-DEPTH so the base controller, GraphQL
    // resolver, and any internal caller that forwards a raw form payload
    // can never reproduce that 500. Verified against prisma/schema.prisma:
    // none of these exist on the DeliveryRequest model; payment choice lives
    // on the Payment row (paymentType), transmission/recipientBusinessName
    // are frontend-only UX fields.
    delete (normalized as any).paymentType;
    delete (normalized as any).transmission;
    delete (normalized as any).transmissionOther;
    delete (normalized as any).recipientBusinessName;

    return normalized;
  }

  /**
   * Converts a scalar foreign-key field (e.g. `customerId`) to the relation
   * connect form (e.g. `customer: { connect: { id } }`) that Prisma's update
   * accepts.
   *
   * Rules (designed to be a no-op for any path that already works):
   *  - If the scalar is absent (undefined): do nothing.
   *  - If the relation object is already present: just strip the scalar
   *    (relation form takes precedence — it's more explicit).
   *  - If the scalar is a non-empty string: convert to { connect: { id } }.
   *  - If the scalar is null and the relation is optional: convert to
   *    { disconnect: true } (semantically identical to Prisma's null).
   *  - Otherwise (empty string, etc.): just strip the scalar.
   */
  private normalizeUpdateRelationField(
    data: any,
    scalarField: string,
    relationField: string,
    isOptional: boolean
  ): void {
    const scalarValue = data[scalarField];

    // Scalar absent — nothing to do.
    if (scalarValue === undefined) {
      return;
    }

    // Relation object already provided — it takes precedence. Just strip the
    // scalar so Prisma doesn't reject it.
    if (data[relationField] !== undefined) {
      delete data[scalarField];
      return;
    }

    if (typeof scalarValue === "string" && scalarValue.trim().length > 0) {
      // Non-empty string → connect.
      data[relationField] = { connect: { id: scalarValue.trim() } };
      delete data[scalarField];
    } else if (scalarValue === null && isOptional) {
      // null on optional relation → disconnect (same semantics as Prisma's null).
      data[relationField] = { disconnect: true };
      delete data[scalarField];
    } else {
      // Empty string or other falsy — just strip it.
      delete data[scalarField];
    }
  }

  private trimRequiredString(value: unknown): string {
    if (typeof value !== "string") {
      return value as string;
    }

    return value.trim();
  }

  private trimOptionalString(value: unknown): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== "string") return value as any;

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeOptionalEmail(value: unknown): string | null | undefined {
    const trimmed = this.trimOptionalString(value);
    if (typeof trimmed !== "string") {
      return trimmed as any;
    }

    return trimmed.toLowerCase();
  }

  private normalizeOptionalState(value: unknown): string | null | undefined {
    const stripped = this.trimOptionalString(value);
    if (typeof stripped !== "string") {
      return stripped as any;
    }

    return stripped.toUpperCase();
  }

  private normalizeUpdateStringField(
    target: Record<string, any>,
    field: string,
    allowNull: boolean
  ): void {
    if (!(field in target)) {
      return;
    }

    const raw = target[field];

    if (raw && typeof raw === "object" && "set" in raw) {
      target[field] = {
        ...raw,
        set: allowNull
          ? this.trimOptionalString(raw.set)
          : this.trimRequiredString(raw.set),
      };
      return;
    }

    target[field] = allowNull
      ? this.trimOptionalString(raw)
      : this.trimRequiredString(raw);
  }

  private normalizeUpdateEmailField(
    target: Record<string, any>,
    field: string
  ): void {
    if (!(field in target)) {
      return;
    }

    const raw = target[field];

    if (raw && typeof raw === "object" && "set" in raw) {
      target[field] = {
        ...raw,
        set: this.normalizeOptionalEmail(raw.set),
      };
      return;
    }

    target[field] = this.normalizeOptionalEmail(raw);
  }

  private normalizeUpdateStateField(
    target: Record<string, any>,
    field: string
  ): void {
    if (!(field in target)) {
      return;
    }

    const raw = target[field];

    if (raw && typeof raw === "object" && "set" in raw) {
      target[field] = {
        ...raw,
        set: this.normalizeOptionalState(raw.set),
      };
      return;
    }

    target[field] = this.normalizeOptionalState(raw);
  }
async submitPickupCompliance(input: {
  deliveryId: string;
  driverId: string;
  vinVerificationCode: string;
  odometerStart: number;
  photos: Array<{
    slotIndex: number;
    imageUrl: string;
  }>;
  dashboardPhotoUrl?: string | null;
}): Promise<any> {
  await this.deliveryComplianceEngine.submitPickupCompliance({
    deliveryId: input.deliveryId,
    driverId: input.driverId,
    vinVerificationCode: this.trimRequiredString(input.vinVerificationCode),
    odometerStart: Number(input.odometerStart),
    photos: (input.photos ?? []).map((photo) => ({
      slotIndex: Number(photo.slotIndex),
      imageUrl: this.trimRequiredString(photo.imageUrl),
    })),
    dashboardPhotoUrl: input.dashboardPhotoUrl ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async submitDropoffCompliance(input: {
  deliveryId: string;
  driverId: string;
  odometerEnd: number;
  photos: Array<{
    slotIndex: number;
    imageUrl: string;
  }>;
  dashboardPhotoUrl?: string | null;
}): Promise<any> {
  await this.deliveryComplianceEngine.submitDropoffCompliance({
    deliveryId: input.deliveryId,
    driverId: input.driverId,
    odometerEnd: Number(input.odometerEnd),
    photos: (input.photos ?? []).map((photo) => ({
      slotIndex: Number(photo.slotIndex),
      imageUrl: this.trimRequiredString(photo.imageUrl),
    })),
    dashboardPhotoUrl: input.dashboardPhotoUrl ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async getDriverWorkflowSummary(input: {
  deliveryId: string;
  driverId: string;
}): Promise<any> {
  return this.deliveryComplianceEngine.getDriverWorkflowSummary(
    input.deliveryId,
    input.driverId
  );
}
// async schedulePreview(input: SchedulePreviewInput): Promise<SchedulePreviewResult> {
//   return this.orchestrator.schedulePreview({
//     quoteId: input.quoteId,
//     serviceType: input.serviceType,
//     customerId: input.customerId ?? null,
//     customerChose: input.customerChose ?? null,
//     pickupWindowStart: input.pickupWindowStart ?? null,
//     pickupWindowEnd: input.pickupWindowEnd ?? null,
//     dropoffWindowStart: input.dropoffWindowStart ?? null,
//     dropoffWindowEnd: input.dropoffWindowEnd ?? null,
//   });
// }
async schedulePreview(
  input: SchedulePreviewBody
): Promise<SchedulePreviewResponseBody> {
   console.log("input in the service", input)
  return this.schedulingPolicyEngine.previewDeliverySchedule({
    quoteId: input.quoteId,
    serviceType: input.serviceType,
    customerId: input.customerId ?? null,
    customerType: input.customerType ?? null,
    customerChose: input.customerChose,
    pickupWindowStart: input.pickupWindowStart ?? null,
    pickupWindowEnd: input.pickupWindowEnd ?? null,
    dropoffWindowStart: input.dropoffWindowStart ?? null,
    dropoffWindowEnd: input.dropoffWindowEnd ?? null,
    afterHoursRequested: input.afterHoursRequested ?? false,
    preferredDate: input.preferredDate ?? null,
  });

}
async cancelDelivery(input: {
  deliveryId: string;
  actorUserId?: string | null;
  actorRole?: EnumDeliveryStatusHistoryActorRole | null;
  note?: string | null;
}): Promise<any> {
  await this.deliveryCancellationEngine.cancelDelivery({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}
async adminCancelDelivery(input: {
  deliveryId: string;
  actorUserId?: string | null;
  reason: string;
  /**
   * Whether to apply the close penalty fee ($48 to customer, $48 to driver).
   * Admin UI should call adminPreviewClosePenalty first, then pass the
   * admin's choice here. Default: false (admin must explicitly opt in).
   */
  applyPenalty?: boolean;
}): Promise<any> {
  await this.adminDeliveryEngine.cancelDelivery({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    reason: input.reason,
    applyPenalty: input.applyPenalty ?? false,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

/**
 * Preview the close penalty for a delivery — used by the admin UI to show
 * the admin the choice (apply $48 penalty or not) BEFORE confirming the
 * cancel. Does NOT write anything.
 */
async adminPreviewClosePenalty(deliveryId: string): Promise<{
  driverCommitted: boolean;
  penaltyAmountDollars: number | null;
  driverId: string | null;
  outcome: "apply_penalty" | "no_penalty" | "no_driver";
  summary: string;
}> {
  // Delegate to the penalty engine via the lifecycle service (which has
  // the engine injected). This keeps the service layer as the single
  // entry point for the controller.
  return this.lifecycleService.previewClosePenalty(deliveryId);
}

async adminReassignDelivery(input: {
  deliveryId: string;
  newDriverId: string;
  actorUserId?: string | null;
  reason?: string | null;
}): Promise<any> {
  await this.adminDeliveryEngine.reassignDelivery({
    deliveryId: input.deliveryId,
    newDriverId: input.newDriverId,
    actorUserId: input.actorUserId ?? null,
    reason: input.reason ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async getDeliveryFinancialSummary(input: {
  deliveryId: string;
}): Promise<any> {
  return this.paymentPayoutEngine.getDeliveryFinancialSummary(
    input.deliveryId
  );
}

async adminInvoicePostpaid(input: {
  deliveryId: string;
  actorUserId?: string | null;
  invoiceId?: string | null;
  note?: string | null;
}): Promise<any> {
  await this.paymentPayoutEngine.adminInvoicePostpaid({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    invoiceId: this.trimOptionalString(input.invoiceId) ?? null,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async adminMarkPostpaidPaid(input: {
  deliveryId: string;
  actorUserId?: string | null;
  note?: string | null;
}): Promise<any> {
  await this.paymentPayoutEngine.adminMarkPostpaidPaid({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async adminMarkPayoutPaid(input: {
  deliveryId: string;
  actorUserId?: string | null;
  providerTransferId?: string | null;
  note?: string | null;
}): Promise<any> {
  await this.paymentPayoutEngine.adminMarkPayoutPaid({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    providerTransferId:
      this.trimOptionalString(input.providerTransferId) ?? null,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.domain.findUnique({ id: input.deliveryId });
}

async ingestDriverLocation(input: {
  userId: string;
  lat: number;
  lng: number;
  recordedAt?: Date;
  useLiveLocation?: boolean;
}): Promise<any> {
  // Prefer socket-enabled version; fall back to original if gateway not available
  if (this.lifecycleService.ingestDriverLocationWithSocket) {
    return this.lifecycleService.ingestDriverLocationWithSocket({
      userId: input.userId,
      lat: input.lat,
      lng: input.lng,
      recordedAt: input.recordedAt ?? new Date(),
      useLiveLocation: input.useLiveLocation,
    });
  }
  return this.lifecycleService.ingestDriverLocation({
    userId: input.userId,
    lat: input.lat,
    lng: input.lng,
    recordedAt: input.recordedAt ?? new Date(),
    useLiveLocation: input.useLiveLocation,
  });
}

async createTrackingLink(input: {
  deliveryId: string;
  expiresInHours?: number;
}): Promise<any> {
  return this.lifecycleService.createTrackingLink({
    deliveryId: input.deliveryId,
    expiresInHours: input.expiresInHours ?? 24,
  });
}

async getTrackingLink(input: {
  deliveryId: string;
}): Promise<any> {
  return this.lifecycleService.getTrackingLink({
    deliveryId: input.deliveryId,
  });
}

/**
 * Task 32: admin-triggered resend — regenerate the share token (old link
 * dies) and email the fresh link to customer + recipient.
 */
async resendTrackingLink(input: {
  deliveryId: string;
}): Promise<any> {
  return this.lifecycleService.resendTrackingLink({
    deliveryId: input.deliveryId,
  });
}

async getPublicTracking(input: {
  token: string;
}): Promise<any> {
  return this.lifecycleService.getPublicTracking({
    token: this.trimRequiredString(input.token),
  });
}

async getAdminDeliveries(input: {
  status?: string | string[] | null;
  from?: Date | null;
  to?: Date | null;
  customerId?: string | null;
  customerType?: string | null;
  serviceType?: string | null;
  urgentOnly?: boolean;
  disputedOnly?: boolean;
  requiresOpsConfirmation?: boolean;
  withoutAssignment?: boolean;
  complianceMissing?: boolean;
  activeWithoutTracking?: boolean;
  staleTracking?: boolean;
  page?: number;
  pageSize?: number;
}): Promise<any> {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.max(1, Math.min(input.pageSize ?? 20, 100));
  const skip = (page - 1) * pageSize;

  const staleCutoff = new Date(Date.now() - 30 * 60 * 1000);

  // Accept every URL shape the admin list receives (see parseEnumList):
  // single value, CSV string, JSON-encoded array, or a router-parsed
  // array. A raw CSV string used to crash Prisma here with "Invalid
  // value for argument `status`" — one of the 500s behind booking errors.
  const statusFilter = parseEnumList(input.status, EnumDeliveryRequestStatus);
  const where: Prisma.DeliveryRequestWhereInput = {
    // CLOSED is now a real DB status — just filter by status directly
    ...(statusFilter ? { status: { in: statusFilter } } : {}),
    ...(input.customerId ? { customerId: input.customerId } : {}),
    ...(input.customerType
      ? { customer: { customerType: input.customerType as any } }
      : {}),
    ...(input.serviceType ? { serviceType: input.serviceType as any } : {}),
    ...(input.urgentOnly === true ? { isUrgent: true } : {}),
    ...(input.disputedOnly === true
      ? {
          OR: [
            { status: EnumDeliveryRequestStatus.DISPUTED },
            { dispute: { isNot: null } },
          ],
        }
      : {}),
    ...(input.requiresOpsConfirmation === true
      ? { requiresOpsConfirmation: true }
      : {}),
    ...(input.withoutAssignment === true
      ? {
          assignments: {
            none: {
              unassignedAt: null,
            },
          },
        }
      : {}),
    ...(input.complianceMissing === true
      ? {
          OR: [
            { compliance: null },
            { compliance: { vinConfirmed: false } },
            { compliance: { pickupCompletedAt: null } },
            { compliance: { dropoffCompletedAt: null } },
          ],
        }
      : {}),
    ...(input.activeWithoutTracking === true
      ? {
          status: EnumDeliveryRequestStatus.ACTIVE,
          OR: [
            { trackingSession: null },
            { trackingSession: { status: { not: "STARTED" as any } } },
          ],
        }
      : {}),
    ...(input.staleTracking === true
      ? {
          status: EnumDeliveryRequestStatus.ACTIVE,
          trackingSession: {
            is: {
              points: {
                none: {
                  recordedAt: {
                    gte: staleCutoff,
                  },
                },
              },
            },
          },
        }
      : {}),
    ...((input.from || input.to)
      ? {
          createdAt: {
            ...(input.from ? { gte: input.from } : {}),
            ...(input.to ? { lte: input.to } : {}),
          },
        }
      : {}),
  };

  const [count, items] = await Promise.all([
    this.prisma.deliveryRequest.count({ where }),
    this.domain.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: [{ isUrgent: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        status: true,
        serviceType: true,
        createdAt: true,
        updatedAt: true,

        pickupAddress: true,
        dropoffAddress: true,
        pickupPin: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        dropoffWindowStart: true,
        dropoffWindowEnd: true,

        etaMinutes: true,
        bufferMinutes: true,
        afterHours: true,
        isUrgent: true,
        sameDayEligible: true,
        requiresOpsConfirmation: true,

        customer: {
          select: {
            id: true,
            customerType: true,
            businessName: true,
            contactName: true,
            contactEmail: true,
            contactPhone: true,
            approvalStatus: true,
          },
        },

        assignments: {
          where: { unassignedAt: null },
          orderBy: { assignedAt: "desc" },
          take: 1,
          select: {
            id: true,
            assignedAt: true,
            driverId: true,
            driver: {
              select: {
                id: true,
                phone: true,
                status: true,
                user: {
                  select: {
                    id: true,
                    fullName: true,
                    email: true,
                    phone: true,
                  },
                },
              },
            },
          },
        },

        compliance: {
          select: {
            id: true,
            vinConfirmed: true,
            vinVerificationCode: true,
            odometerStart: true,
            odometerEnd: true,
            pickupCompletedAt: true,
            dropoffCompletedAt: true,
            verifiedByUserId: true,
            verifiedByAdminAt: true,
            updatedAt: true,
          },
        },

        dispute: {
          select: {
            id: true,
            status: true,
            reason: true,
            legalHold: true,
            openedAt: true,
            resolvedAt: true,
            closedAt: true,
          },
        },

        payment: {
          select: {
            id: true,
            amount: true,
            paymentType: true,
            provider: true,
            status: true,
            invoiceId: true,
            authorizedAt: true,
            capturedAt: true,
            paidAt: true,
          },
        },

        payout: {
          select: {
            id: true,
            driverId: true,
            grossAmount: true,
            insuranceFee: true,
            platformFee: true,
            netAmount: true,
            driverSharePct: true,
            status: true,
            paidAt: true,
          },
        },

        trackingSession: {
          select: {
            id: true,
            status: true,
            startedAt: true,
            stoppedAt: true,
            drivenMiles: true,
            points: {
              orderBy: { recordedAt: "desc" },
              take: 1,
              select: {
                id: true,
                lat: true,
                lng: true,
                recordedAt: true,
              },
            },
          },
        },

        _count: {
          select: {
            statusHistory: true,
            evidence: true,
            audits: true,
            notifications: true,
          },
        },

        // "Closed by" actorRole — fetch the most recent CLOSED status
        // history entry so the frontend can show "Closed by Admin/Customer"
        statusHistory: {
          where: { toStatus: "CLOSED" as any },
          orderBy: { createdAt: "desc" as any },
          take: 1,
          select: {
            actorRole: true,
            toStatus: true,
          },
        },
      },
    }),
  ]);

  return {
    items: items.map((row: any) => {
      const activeAssignment = row.assignments?.[0] ?? null;
      const latestTrackingPoint = row.trackingSession?.points?.[0] ?? null;

      // "Closed by" actorRole for CLOSED deliveries
      const closedEntry = row.statusHistory?.find(
        (h: any) => h.toStatus === EnumDeliveryRequestStatus.CLOSED
      );
      const closedByActorRole =
        row.status === EnumDeliveryRequestStatus.CLOSED && closedEntry
          ? closedEntry.actorRole
          : null;

      // "Cancelled by" actorRole for CANCELLED deliveries
      const cancelledEntry = row.statusHistory?.find(
        (h: any) => h.toStatus === EnumDeliveryRequestStatus.CANCELLED
      );
      const cancelledByActorRole =
        row.status === EnumDeliveryRequestStatus.CANCELLED && cancelledEntry
          ? cancelledEntry.actorRole
          : null;

      return {
        id: row.id,
        status: row.status,
        serviceType: row.serviceType,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,

        customer: row.customer,
        pickup: {
          address: row.pickupAddress,
          pin: row.pickupPin,
          windowStart: row.pickupWindowStart,
          windowEnd: row.pickupWindowEnd,
        },
        dropoff: {
          address: row.dropoffAddress,
          windowStart: row.dropoffWindowStart,
          windowEnd: row.dropoffWindowEnd,
        },

        scheduling: {
          etaMinutes: row.etaMinutes,
          bufferMinutes: row.bufferMinutes,
          sameDayEligible: row.sameDayEligible,
          requiresOpsConfirmation: row.requiresOpsConfirmation,
          afterHours: row.afterHours,
          isUrgent: row.isUrgent,
        },

        activeAssignment,
        compliance: row.compliance,
        dispute: row.dispute,
        payment: row.payment,
        payout: row.payout,

        tracking: {
          sessionId: row.trackingSession?.id ?? null,
          status: row.trackingSession?.status ?? null,
          startedAt: row.trackingSession?.startedAt ?? null,
          stoppedAt: row.trackingSession?.stoppedAt ?? null,
          drivenMiles: row.trackingSession?.drivenMiles ?? null,
          latestPoint: latestTrackingPoint,
          stale:
            row.status === EnumDeliveryRequestStatus.ACTIVE &&
            (!latestTrackingPoint ||
              new Date(latestTrackingPoint.recordedAt).getTime() <
                staleCutoff.getTime()),
        },

        counts: row._count,

        // "Closed by" actor role for CLOSED deliveries
        closedByActorRole,

        // "Cancelled by" actor role for CANCELLED deliveries
        cancelledByActorRole,
      };
    }),
    count,
    page,
    pageSize,
    filtersApplied: {
      status: input.status ?? null,
      from: input.from ?? null,
      to: input.to ?? null,
      customerId: input.customerId ?? null,
      customerType: input.customerType ?? null,
      serviceType: input.serviceType ?? null,
      urgentOnly: input.urgentOnly === true,
      disputedOnly: input.disputedOnly === true,
      requiresOpsConfirmation: input.requiresOpsConfirmation === true,
      withoutAssignment: input.withoutAssignment === true,
      complianceMissing: input.complianceMissing === true,
      activeWithoutTracking: input.activeWithoutTracking === true,
      staleTracking: input.staleTracking === true,
    },
  };
}

/**
 * Global delivery status counts — NOT affected by filters or pagination.
 *
 * Used by the admin deliveries page KPI cards so the counts stay stable
 * when the admin changes filters or pages.
 *
 * Key logic:
 *   - "COMPLETED" (display) = status COMPLETED + HAS dropoff evidence
 *   - "CLOSED" (display)    = status COMPLETED + NO dropoff evidence
 *     (closed by admin/customer without the driver completing the normal
 *     dropoff compliance flow)
 *   - All other statuses map 1:1 to their DB status.
 *
 * Returns an object like:
 *   { DRAFT, QUOTED, LISTED, BOOKED, ACTIVE, COMPLETED, CLOSED,
 *     CANCELLED, EXPIRED, DISPUTED, total, disputedCount }
 */
async getAdminDeliveryStats(): Promise<{
  DRAFT: number;
  QUOTED: number;
  LISTED: number;
  BOOKED: number;
  ACTIVE: number;
  COMPLETED: number;
  CLOSED: number;
  CANCELLED: number;
  EXPIRED: number;
  DISPUTED: number;
  total: number;
  disputedCount: number;
}> {
  // CLOSED is now a real DB status — just count by status directly
  const rows = await this.prisma.deliveryRequest.groupBy({
    by: ["status"],
    _count: { _all: true },
  });

  const disputedCount = await this.prisma.deliveryRequest.count({
    where: {
      OR: [
        { status: EnumDeliveryRequestStatus.DISPUTED },
        { dispute: { isNot: null } },
      ],
    },
  });

  const counts: Record<string, number> = {
    DRAFT: 0, QUOTED: 0, LISTED: 0, BOOKED: 0, ACTIVE: 0,
    COMPLETED: 0, CLOSED: 0, CANCELLED: 0, EXPIRED: 0, DISPUTED: 0,
  };

  let total = 0;
  for (const row of rows) {
    const status = row.status as string;
    const count = row._count._all;
    total += count;
    if (counts[status] !== undefined) {
      counts[status] = count;
    }
  }

  return { ...counts, total, disputedCount } as any;
}

async getAdminDeliveryDetail(input: {
  deliveryId: string;
}): Promise<any> {
  const delivery = await this.domain.findUnique(
    { id: input.deliveryId },
    {
      id: true,
      status: true,
      serviceType: true,
      createdAt: true,
      updatedAt: true,
      createdByRole: true,
      customerChose: true,

      pickupAddress: true,
      pickupLat: true,
      pickupLng: true,
      pickupPlaceId: true,
      pickupState: true,
      pickupPin: true,
      pickupWindowStart: true,
      pickupWindowEnd: true,

      dropoffAddress: true,
      dropoffLat: true,
      dropoffLng: true,
      dropoffPlaceId: true,
      dropoffState: true,
      dropoffWindowStart: true,
      dropoffWindowEnd: true,

      licensePlate: true,
      vehicleColor: true,
      vehicleMake: true,
      vehicleModel: true,
      vinVerificationCode: true,

      recipientName: true,
      recipientEmail: true,
      recipientPhone: true,

      etaMinutes: true,
      bufferMinutes: true,
      sameDayEligible: true,
      requiresOpsConfirmation: true,
      afterHours: true,
      isUrgent: true,
      urgentBonusAmount: true,
      trackingShareToken: true,
      trackingShareExpiresAt: true,

      customer: {
        select: {
          id: true,
          customerType: true,
          approvalStatus: true,
          businessName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          phone: true,
          postpaidEnabled: true,
          pricingConfigId: true,
          pricingModeOverride: true,
          userId: true,
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
              isActive: true,
              emailVerifiedAt: true,
            },
          },
        },
      },

      createdBy: {
        select: {
          id: true,
          username: true,
          email: true,
          fullName: true,
          phone: true,
          roles: true,
          isActive: true,
        },
      },

      quote: {
        select: {
          id: true,
          serviceType: true,
          pricingMode: true,
          mileageCategory: true,
          pickupAddress: true,
          dropoffAddress: true,
          distanceMiles: true,
          estimatedPrice: true,
          feesBreakdown: true,
          pricingSnapshot: true,
          routePolyline: true,
          createdAt: true,
        },
      },

      payment: {
        select: {
          id: true,
          amount: true,
          paymentType: true,
          provider: true,
          status: true,
          // Task 126: let the admin page pre-check refund eligibility
          // (fully-refunded / non-refundable status) BEFORE the admin tries.
          refundStatus: true,
          refundedAmountCents: true,
          // Task 128: when the refund actually completed — shown on the
          // delivery page's refund badges / fully-refunded note.
          refundedAt: true,
          invoiceId: true,
          authorizedAt: true,
          capturedAt: true,
          paidAt: true,
          createdAt: true,
          updatedAt: true,
        },
      },

      payout: {
        select: {
          id: true,
          driverId: true,
          grossAmount: true,
          insuranceFee: true,
          platformFee: true,
          netAmount: true,
          driverSharePct: true,
          status: true,
          paidAt: true,
          createdAt: true,
          updatedAt: true,
        },
      },

      compliance: {
        select: {
          id: true,
          vinConfirmed: true,
          vinVerificationCode: true,
          odometerStart: true,
          odometerEnd: true,
          pickupCompletedAt: true,
          dropoffCompletedAt: true,
          verifiedByUserId: true,
          verifiedByAdminAt: true,
          createdAt: true,
          updatedAt: true,
        },
      },

      dispute: {
        select: {
          id: true,
          status: true,
          reason: true,
          legalHold: true,
          openedAt: true,
          resolvedAt: true,
          closedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      },

      assignments: {
        orderBy: { assignedAt: "desc" },
        select: {
          id: true,
          driverId: true,
          assignedAt: true,
          unassignedAt: true,
          reason: true,
          assignedBy: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
          driver: {
            select: {
              id: true,
              phone: true,
              profilePhotoUrl: true,
              selfiePhotoUrl: true,
              status: true,
              user: {
                select: {
                  id: true,
                  fullName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          },
        },
      },

      evidence: {
        select: {
          id: true,
          phase: true,
          type: true,
          slotIndex: true,
          imageUrl: true,
          value: true,
          createdAt: true,
          updatedAt: true,
        },
      },

      trackingSession: {
        select: {
          id: true,
          status: true,
          startedAt: true,
          stoppedAt: true,
          drivenMiles: true,
          points: {
            orderBy: { recordedAt: "desc" },
            take: 50,
            select: {
              id: true,
              lat: true,
              lng: true,
              recordedAt: true,
            },
          },
        },
      },

      _count: {
        select: {
          assignments: true,
          audits: true,
          evidence: true,
          evidenceExports: true,
          notifications: true,
          resubmissions: true,
          scheduleChanges: true,
          statusHistory: true,
        },
      },
    }
  );

  if (!delivery) {
    throw new NotFoundException("Delivery request not found");
  }

  const [statusHistory, audits, notifications, financialSummary] =
    await Promise.all([
      this.prisma.deliveryStatusHistory.findMany({
        where: { deliveryId: input.deliveryId },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { deliveryId: input.deliveryId },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.notificationEvent.findMany({
        where: { deliveryId: input.deliveryId },
        orderBy: { createdAt: "desc" },
      }),
      this.paymentPayoutEngine.getDeliveryFinancialSummary(input.deliveryId),
    ]);

  return {
    ...delivery,
    activeAssignment:
      delivery.assignments?.find((a: any) => !a.unassignedAt) ?? null,
    statusHistory,
    audits,
    notifications,
    financialSummary,

    // "Closed by" actor role for CLOSED deliveries
    closedByActorRole:
      delivery.status === EnumDeliveryRequestStatus.CLOSED
        ? statusHistory.find((e: any) => e.toStatus === "CLOSED")?.actorRole ?? null
        : null,

    // "Cancelled by" actor role for CANCELLED deliveries — mirrors
    // closedByActorRole so the admin UI can show "Cancelled by Admin" vs
    // "Cancelled by Dealer" instead of a generic "Cancelled" badge.
    cancelledByActorRole:
      delivery.status === EnumDeliveryRequestStatus.CANCELLED
        ? statusHistory.find((e: any) => e.toStatus === "CANCELLED")?.actorRole ?? null
        : null,
  };
}
async adminAssignDriver(input: {
  deliveryId: string;
  driverId: string;
  actorUserId?: string | null;
  reason?: string | null;
}): Promise<any> {
  await this.adminDeliveryEngine.assignDriver({
    deliveryId: input.deliveryId,
    driverId: input.driverId,
    actorUserId: input.actorUserId ?? null,
    reason: this.trimOptionalString(input.reason) ?? null,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}

async adminReassignDeliveryV2(input: {
  deliveryId: string;
  newDriverId: string;
  actorUserId?: string | null;
  reason?: string | null;
}): Promise<any> {
  await this.adminDeliveryEngine.reassignDelivery({
    deliveryId: input.deliveryId,
    newDriverId: input.newDriverId,
    actorUserId: input.actorUserId ?? null,
    reason: this.trimOptionalString(input.reason) ?? null,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}
async adminForceCancelDelivery(input: {
  deliveryId: string;
  actorUserId?: string | null;
  reason: string;
  applyPenalty?: boolean;
}): Promise<any> {
  await this.adminDeliveryEngine.forceCancelDelivery({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    reason: this.trimRequiredString(input.reason),
    applyPenalty: input.applyPenalty ?? false,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}

/**
 * Close a delivery (dealer/customer path).
 * Marks the delivery as CLOSED instead of COMPLETED.
 */
async closeDelivery(input: {
  deliveryId: string;
  actorUserId?: string | null;
  actorRole?: string | null;
  reason?: string | null;
  applyPenalty?: boolean;
}): Promise<any> {
  await this.lifecycleService.closeDelivery({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    actorRole: (input.actorRole as any) ?? null,
    reason: this.trimOptionalString(input.reason) ?? null,
    applyPenalty: input.applyPenalty ?? true,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}

async adminOpenDispute(input: {
  deliveryId: string;
  actorUserId?: string | null;
  reason: string;
  note?: string | null;
  legalHold?: boolean;
}): Promise<any> {
  await this.adminDeliveryEngine.openDispute({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    reason: this.trimRequiredString(input.reason),
    note: this.trimOptionalString(input.note) ?? null,
    legalHold: input.legalHold === true,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}

async adminSetLegalHold(input: {
  deliveryId: string;
  actorUserId?: string | null;
  legalHold: boolean;
  note?: string | null;
}): Promise<any> {
  await this.adminDeliveryEngine.setLegalHold({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    legalHold: input.legalHold === true,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}
async adminApproveCompliance(input: {
  deliveryId: string;
  actorUserId?: string | null;
  note?: string | null;
}): Promise<any> {
  await this.adminDeliveryEngine.approveCompliance({
    deliveryId: input.deliveryId,
    actorUserId: input.actorUserId ?? null,
    note: this.trimOptionalString(input.note) ?? null,
  });

  return this.getAdminDeliveryDetail({
    deliveryId: input.deliveryId,
  });
}
async deliveryRequestLookupList(): Promise<
  { id: string; label: string | null; status: EnumDeliveryRequestStatus }[]
> {
  const rows = await this.prisma.deliveryRequest.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      licensePlate: true,
      vehicleMake: true,
      vehicleModel: true,
      pickupAddress: true,
      dropoffAddress: true,
      recipientName: true,
    },
  });

  return rows.map((row) => {
    const vehicle =
      [row.vehicleMake, row.vehicleModel].filter(Boolean).join(" ") ||
      row.licensePlate ||
      null;

    const route =
      row.pickupAddress && row.dropoffAddress
        ? `${row.pickupAddress} → ${row.dropoffAddress}`
        : row.pickupAddress || row.dropoffAddress || null;

    const label =
      vehicle && route
        ? `${vehicle} • ${route}`
        : vehicle || route || row.recipientName || row.id;

    return {
      id: row.id,
      label,
      status: row.status,
    };
  });
}
async createDeliveryDraftFromQuote(
  input: CreateDeliveryDraftFromQuoteInput
): Promise<any> {
  const created = await this.orchestrator.createDeliveryDraftFromQuote({
    ...input,
    licensePlate: this.trimOptionalString(input.licensePlate) ?? null,
    vehicleColor: this.trimOptionalString(input.vehicleColor) ?? null,
    vehicleMake: this.trimOptionalString(input.vehicleMake) ?? null,
    vehicleModel: this.trimOptionalString(input.vehicleModel) ?? null,
    vinVerificationCode: this.trimOptionalString(input.vinVerificationCode) ?? null,
    recipientName: this.trimOptionalString(input.recipientName) ?? null,
    recipientEmail: this.normalizeOptionalEmail(input.recipientEmail) ?? null, 
    recipientPhone: this.trimOptionalString(input.recipientPhone) ?? null,
  });

  return this.domain.findUnique({ id: created.id });
}

async createIndividualDeliveryDraftFromQuote(
  input: CreateIndividualDeliveryDraftFromQuoteInput
): Promise<any> {
  const result =
    await this.orchestrator.createIndividualDeliveryDraftFromQuote({
      customerId: input.customerId ?? null,
      customerEmail: this.normalizeOptionalEmail(input.customerEmail) ?? null,
      customerName: this.trimOptionalString(input.customerName) ?? null,
      customerPhone: this.trimOptionalString(input.customerPhone) ?? null,

      quoteId: input.quoteId,
      serviceType: input.serviceType,

      savedVehicleId: input.savedVehicleId ?? null,
      saveVehicleForFuture: input.saveVehicleForFuture === true,

      pickupWindowStart: input.pickupWindowStart ?? null,
      pickupWindowEnd: input.pickupWindowEnd ?? null,
      dropoffWindowStart: input.dropoffWindowStart ?? null,
      dropoffWindowEnd: input.dropoffWindowEnd ?? null,

      licensePlate: this.trimOptionalString(input.licensePlate) ?? null,
      vehicleColor: this.trimOptionalString(input.vehicleColor) ?? null,
      vehicleMake: this.trimOptionalString(input.vehicleMake) ?? null,
      vehicleModel: this.trimOptionalString(input.vehicleModel) ?? null,
      vinVerificationCode: this.trimOptionalString(input.vinVerificationCode) ?? null,

      recipientName: this.trimOptionalString(input.recipientName) ?? null,
      recipientEmail:
        this.normalizeOptionalEmail(input.recipientEmail) ?? null,
      recipientPhone: this.trimOptionalString(input.recipientPhone) ?? null,
      specialInstructions:
        this.trimOptionalString(input.specialInstructions) ?? null,

      afterHours: input.afterHours === true,
      isUrgent: input.isUrgent === true,
    });

  return this.domain.findUnique({ id: result.id });
}

  // ── Service-area gate (pickup only) ─────────────────────────────────
  // The admin-drawn polygon (Admin → Service Area) is THE reference for
  // where pickup is allowed. The landing page pre-checks through the
  // public endpoint and quote preview enforces the same evaluator —
  // this gate closes the remaining paths: DIRECT delivery creation
  // (dealer/admin REST + GraphQL) and the update moments that (re)
  // decide where pickup happens.
  //
  // WHEN the gate fires (product decision, deliberately narrow):
  //  • CREATE — only when the request is born live (QUOTED/LISTED/
  //    BOOKED/ACTIVE). DRAFT and EXPIRED creates skip: quote acceptance
  //    seeds drafts with placeholder addresses (""), and the publish /
  //    reactivation update below is the moment of truth.
  //  • UPDATE, dormant → live — DRAFT → LISTED (dealer publishes) and
  //    EXPIRED → any live status (ops reactivates). These transitions
  //    re-open the pickup decision, so the current address is checked.
  //  • UPDATE, pickup moved — the payload actually changes the pickup
  //    address/coords on a non-finished delivery. UNCHANGED values
  //    never re-check: a form that echoes every field back must not be
  //    blocked later just because the polygon shrank in the meantime.
  //
  // WHEN it stays silent:
  //  • LISTED → BOOKED (driver books) and EVERY status change after
  //    that (BOOKED → ACTIVE → COMPLETED/CLOSED/CANCELLED/DISPUTED,
  //    LISTED → EXPIRED expiry sweeps) — the location was already
  //    decided; lifecycle churn must never pay for a re-check.
  //  • QUOTED → LISTED — the quote itself was the gate ("when the
  //    system sees it as a quote in the first place").
  //  • Finished history (COMPLETED/CLOSED/CANCELLED/DISPUTED) — stays
  //    editable for ops fixes.
  //
  // Always: PICKUP only (drop-off is California-wide on the quote path,
  // matching the landing page promise); coordinates win when the caller
  // sends them, otherwise the address is geocoded; a CHANGED address
  // never reuses stale stored coordinates; fail-open on infra outages.
  private static readonly AREA_LIVE_STATUSES = new Set<string>([
    "QUOTED",
    "LISTED",
    "BOOKED",
    "ACTIVE",
  ]);
  /** Sitting requests: not yet published, or expired. Coming back to
   *  life from these states re-opens the pickup decision. */
  private static readonly AREA_DORMANT_STATUSES = new Set<string>([
    "DRAFT",
    "EXPIRED",
  ]);
  /** After-booking outcomes: the job ran (or died) — history now. */
  private static readonly AREA_FINISHED_STATUSES = new Set<string>([
    "COMPLETED",
    "CLOSED",
    "CANCELLED",
    "DISPUTED",
  ]);

  /** Create-side trigger: fire only for live-born creates. */
  private async enforcePickupServiceAreaOnCreate(data: {
    pickupAddress?: string | null;
    pickupLat?: number | null;
    pickupLng?: number | null;
    status?: EnumDeliveryRequestStatus | null;
  }): Promise<void> {
    if (!this.serviceAreaService) return; // fail-open (harness without GeoModule)
    const status = String(data.status ?? "DRAFT");
    if (
      status === "DRAFT" ||
      status === "EXPIRED" ||
      DeliveryRequestService.AREA_FINISHED_STATUSES.has(status)
    ) {
      return;
    }
    await this.validatePickupLocation(data, null);
  }

  /** Update-side trigger: fire only when the pickup is actually being
   *  (re)decided — the request comes back to life from DRAFT/EXPIRED,
   *  or the payload really moves the pickup. Status churn after booking
   *  (LISTED → BOOKED → ACTIVE → …) never reaches the evaluator. */
  private async enforcePickupServiceAreaOnUpdate(
    data: {
      pickupAddress?: string | null;
      pickupLat?: number | null;
      pickupLng?: number | null;
      status?: EnumDeliveryRequestStatus | null;
    },
    where: Prisma.DeliveryRequestWhereUniqueInput | undefined
  ): Promise<void> {
    const touchesPickup =
      data.pickupAddress !== undefined ||
      data.pickupLat !== undefined ||
      data.pickupLng !== undefined;
    const targetsLiveStatus =
      data.status !== undefined &&
      DeliveryRequestService.AREA_LIVE_STATUSES.has(String(data.status));
    if (!touchesPickup && !targetsLiveStatus) return; // pure lifecycle churn
    if (!this.serviceAreaService || !where) return;

    const current = await this.prisma.deliveryRequest
      .findUnique({
        where,
        select: {
          pickupAddress: true,
          pickupLat: true,
          pickupLng: true,
          status: true,
        },
      })
      .catch(() => null);
    if (!current) return;

    // Finished history stays editable for ops fixes — no re-checks.
    if (
      DeliveryRequestService.AREA_FINISHED_STATUSES.has(String(current.status))
    )
      return;

    // Dormant → live: dealer publishes a draft, ops reactivates an
    // expired listing. The pickup decision re-opens — always check.
    const comesBackToLife =
      targetsLiveStatus &&
      DeliveryRequestService.AREA_DORMANT_STATUSES.has(String(current.status));

    // Pickup moved? Unchanged values (forms echoing every field back)
    // must NOT re-check — a polygon that shrank after go-live must not
    // brick an unrelated edit of a live delivery.
    const addressChanged =
      data.pickupAddress !== undefined &&
      String(data.pickupAddress ?? "").trim() !==
        String(current.pickupAddress ?? "").trim();
    const latChanged =
      data.pickupLat !== undefined && data.pickupLat !== current.pickupLat;
    const lngChanged =
      data.pickupLng !== undefined && data.pickupLng !== current.pickupLng;

    if (!comesBackToLife && !addressChanged && !latChanged && !lngChanged)
      return;

    await this.validatePickupLocation(data, current);
  }

  /** The shared decision: evaluate the EFFECTIVE pickup (payload wins,
   *  a changed address never reuses stale stored coordinates) against
   *  the current admin polygon. Throws when outside; fails open when
   *  the geocoder/evaluator cannot answer (infra outage). */
  private async validatePickupLocation(
    data: {
      pickupAddress?: string | null;
      pickupLat?: number | null;
      pickupLng?: number | null;
    },
    current: {
      pickupAddress: string;
      pickupLat: number | null;
      pickupLng: number | null;
    } | null
  ): Promise<void> {
    if (!this.serviceAreaService) return;

    const address = String(
      data.pickupAddress ?? current?.pickupAddress ?? ""
    ).trim();
    const addressChanged =
      current != null &&
      data.pickupAddress !== undefined &&
      data.pickupAddress !== current.pickupAddress;
    const lat =
      data.pickupLat !== undefined
        ? data.pickupLat
        : addressChanged
        ? null
        : (current?.pickupLat ?? null);
    const lng =
      data.pickupLng !== undefined
        ? data.pickupLng
        : addressChanged
        ? null
        : (current?.pickupLng ?? null);
    if (!address && (lat == null || lng == null)) return;

    let inArea: boolean;
    if (lat != null && lng != null) {
      inArea = await this.serviceAreaService.isPointInArea(lat, lng);
    } else {
      inArea = await this.serviceAreaService.isAddressInArea(address);
    }
    if (!inArea) {
      throw new BadRequestException(
        "Pickup address is outside our service area. Drop-off can be anywhere in California, but pickup must be inside the zone we serve."
      );
    }
  }
}
