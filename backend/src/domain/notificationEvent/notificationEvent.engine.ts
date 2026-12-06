// src/domain/notificationEvent/notificationEvent.engine.ts
import { Injectable, Logger, Optional, Inject, forwardRef } from "@nestjs/common";
import {
  EnumNotificationEventChannel,
  EnumNotificationEventStatus,
  EnumNotificationEventType,
  EnumScheduleChangeRequestRequestedByRole,
  EnumUserRoles,
  Prisma,
} from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { MailService } from "../../common/mail/mail.service";
import { TrackingGateway } from "../../gateways/tracking.gateway";
// Task 139: the WhatsApp deep link in customer delivery emails is built
// from the admin-editable link stored in AppSetting (WHATSAPP_SUPPORT_
// SETTINGS.supportUrl) — read directly via prisma (importing the service
// would create a module cycle). Constants + builder come from appSetting.
import {
  DEFAULT_WHATSAPP_SUPPORT_URL,
  WHATSAPP_SUPPORT_SETTINGS_KEY,
  buildWhatsappDeepLink,
} from "../../appSetting/appSetting.service";

type Tx = Prisma.TransactionClient;

type QueueNotificationInput = {
  actorUserId?: string | null;
  customerId?: string | null;
  deliveryId?: string | null;
  driverId?: string | null;

  // ── The actual recipient of this notification ──
  // If not provided, queueAndSend will derive it from the templateCode
  // + customerId/driverId. Explicitly setting this is preferred for
  // clarity, but the auto-derivation ensures backward compat.
  toUserId?: string | null;

  channel: EnumNotificationEventChannel;
  type: EnumNotificationEventType;

  subject?: string | null;
  body?: string | null;
  templateCode?: string | null;

  toEmail?: string | null;
  toPhone?: string | null;

  payload?: Prisma.InputJsonValue | null;
};

@Injectable()
export class NotificationEventEngine {
  private readonly logger = new Logger(NotificationEventEngine.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    @Optional() @Inject(forwardRef(() => TrackingGateway))
    private readonly trackingGateway?: TrackingGateway
  ) {}

  async queueAndSend(input: QueueNotificationInput) {
    // ── Derive toUserId if not explicitly provided ──
    // This is the KEY fix for the notification routing bug. The
    // templateCode tells us WHO the notification is for:
    //   *-customer, dealer-*, customer-*  → customer.userId
    //   *-driver, driver-*, payout-*      → driver.userId
    //   admin-*, commission-*, pricing-*   → actorUserId (admin)
    //
    // VISIBILITY RULE (owner requirement): an inbox only ever holds
    // notifications addressed to ITS OWN user id — admins see admin
    // notifications, customers theirs, drivers theirs. So when a
    // customer/driver notification has no linked user account to route
    // to, it becomes EMAIL-ONLY (toUserId = null, visible in NO bell) —
    // it must NEVER fall back to actorUserId, which is usually the ADMIN
    // who performed the action. That fallback is exactly how "Your
    // customer account has been approved" (Hi Alex Private) ended up in
    // the admin's bell.
    let toUserId = input.toUserId ?? null;

    if (!toUserId) {
      const tc = (input.templateCode || '').toLowerCase();

      // Admin-facing notifications
      const isAdminNotif =
        tc.includes('admin') ||
        tc.includes('commission') ||
        tc.includes('pricing-edit') ||
        tc.includes('usage-report') ||
        tc.includes('remainder-uncollectible') ||
        tc.includes('compensation') ||
        tc.includes('lock-in-retained');

      // Driver-facing notifications
      const isDriverNotif =
        tc.includes('driver') ||
        tc.includes('payout') ||
        tc.includes('booked') ||
        tc.includes('trip-started-driver') ||
        tc.includes('dispute-opened-driver') ||
        tc.includes('payout-initiated') ||
        tc.includes('payout-paid') ||
        tc.includes('payout-failed') ||
        tc.includes('support-');

      if (isAdminNotif) {
        toUserId = input.actorUserId ?? null;
      } else if (isDriverNotif && input.driverId) {
        const driver = await this.prisma.driver.findUnique({
          where: { id: input.driverId },
          select: { userId: true },
        });
        // Driver's linked user ONLY — no actor fallback (see rule above).
        toUserId = driver?.userId ?? null;
      } else if (input.customerId) {
        // Customer/dealer-facing notification
        const customer = await this.prisma.customer.findUnique({
          where: { id: input.customerId },
          select: { userId: true },
        });
        // Customer's linked user ONLY — no actor fallback (see rule
        // above). With no linked user the email still goes out via
        // toEmail; it just appears in nobody's bell.
        toUserId = customer?.userId ?? null;
      } else {
        toUserId = input.actorUserId ?? null;
      }
    }

    // ── Cross-role duplicate guard ──
    // Keeps one inbox from receiving two differently-worded role emails for
    // the same delivery (e.g. the platform owner holding both the dealer and
    // the driver account, or a dealer who listed themselves as the delivery
    // recipient). Each send is addressed to the role-correct inbox, but when
    // one human occupies several roles both copies land in the same inbox.
    // Rule: per delivery, an inbox receives at most ONE role's email.
    if (
      await this.shouldSuppressCrossRoleEmail({
        channel: input.channel,
        deliveryId: input.deliveryId,
        toEmail: input.toEmail,
        templateCode: input.templateCode,
      })
    ) {
      this.logger.warn(
        `Cross-role duplicate email suppressed: delivery=${input.deliveryId}, to=${input.toEmail}, template=${input.templateCode}`
      );
      return null;
    }

    const created = await this.prisma.notificationEvent.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        customerId: input.customerId ?? null,
        deliveryId: input.deliveryId ?? null,
        driverId: input.driverId ?? null,
        toUserId,
        channel: input.channel,
        type: input.type,
        status: EnumNotificationEventStatus.QUEUED,
        subject: input.subject ?? null,
        body: input.body ?? null,
        templateCode: input.templateCode ?? null,
        toEmail: input.toEmail ?? null,
        toPhone: input.toPhone ?? null,
        payload: input.payload ?? undefined,
      },
    });

    // Fire-and-forget: push `notification:created` to all relevant user rooms
    // so the NotificationBell dropdowns update in real time. We do this BEFORE
    // deliver() so the bell updates even if SMTP is slow / unconfigured.
    // Errors are swallowed on purpose — socket push is best-effort.
    this.broadcastNotificationCreated(created).catch((err) => {
      this.logger.debug(
        `broadcastNotificationCreated failed (non-fatal): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    });

    // Fire-and-forget delivery. The event row is already persisted (status
    // QUEUED) and the socket broadcast has been dispatched above, so the
    // HTTP request that triggered this notification can return immediately.
    //
    // Previously deliver() was awaited inline, which meant every action that
    // sends an email (Resend Invite, Invite Driver, approvals, ...) blocked
    // on a live SMTP round-trip with no timeout configured. When the SMTP
    // server was slow, the request hung until the gateway timed out and the
    // caller saw a failure even though the email eventually went out — this
    // was the intermittent "Resend Invite shows an error" report.
    //
    // deliver() itself persists the final SENT/FAILED status on the event
    // row, so state is never lost; only latency moved off the request path.
    // No caller inspects the awaited return value, and delivery errors were
    // already swallowed before this change.
    void this.deliver(created.id).catch((error) => {
      this.logger.error(
        `Notification delivery failed for event ${created.id}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    });

    return created;
  }

  /**
   * Resolve the user who should see this notification in their bell and
   * push a `notification:created` socket event to that user's room.
   *
   * With the toUserId fix, we push ONLY to the actual recipient —
   * not to the actor or customer/driver who happen to be related.
   * This prevents the bug where admin sees dealer notifications,
   * driver sees dealer notifications, etc.
   */
  private async broadcastNotificationCreated(event: {
    id: string;
    actorUserId: string | null;
    customerId: string | null;
    driverId: string | null;
    deliveryId: string | null;
    type: EnumNotificationEventType;
    subject: string | null;
    body: string | null;
    templateCode: string | null;
    createdAt: Date;
    payload?: Prisma.JsonValue | null;
    toUserId: string | null;
  }) {
    if (!this.trackingGateway) {
      return;
    }

    // Push ONLY to the actual recipient (toUserId). A notification with
    // no bell recipient (toUserId null — email-only) rings NO ONE's bell,
    // including the actor's: the strict /my/inbox filter would show
    // nothing anyway, and ringing it just burns a phantom refetch on the
    // actor's device (usually the admin who performed the action).
    const userId = event.toUserId;
    if (!userId) {
      return;
    }

    const notificationPayload = {
      id: event.id,
      type: event.type,
      subject: event.subject,
      body: event.body,
      deliveryId: event.deliveryId,
      customerId: event.customerId,
      driverId: event.driverId,
      templateCode: event.templateCode,
      createdAt: event.createdAt,
      payload: event.payload ?? null,
    };

    await this.trackingGateway.emitNotificationCreated({
      userId,
      notification: notificationPayload,
    });
  }

  /**
   * Role bucket for an email template code — used by the cross-role
   * duplicate guard. Driver-worded, dealer/customer-worded and
   * recipient-worded emails are different roles. Returns null for
   * admin/ops/support/verification templates, which are exempt: they are
   * not tied to a delivery's role split and must never be suppressed.
   */
  private classifyEmailRole(
    templateCode?: string | null
  ): "driver" | "customer" | "recipient" | null {
    const tc = (templateCode ?? "").toLowerCase();
    if (!tc) return null;

    // Driver first: codes like "delivery-cancelled-lock-in-driver" contain
    // both "delivery-" and "driver" — the driver intent wins.
    if (tc.includes("driver") || tc.startsWith("payout-")) return "driver";
    if (tc.includes("recipient")) return "recipient";
    if (
      tc.includes("customer") ||
      tc.includes("dealer") ||
      tc.includes("delivery-") ||
      tc.includes("booked") ||
      tc.includes("listed") ||
      tc.includes("lock-in") ||
      tc.includes("tracking") ||
      tc.includes("trip-")
    ) {
      return "customer";
    }

    return null;
  }

  /**
   * Cross-role duplicate guard.
   *
   * Every email IS addressed to the role-correct inbox: driver emails go to
   * driver.user.email, dealer emails to customer.user.email, recipient
   * copies to delivery.recipientEmail. But one HUMAN can occupy several
   * roles on the same delivery, and then both copies land in one inbox —
   * e.g. "A booked delivery was cancelled" (driver wording) AND "Your
   * delivery has been cancelled" (dealer wording) arriving together.
   *
   * Rule: for one delivery, an inbox receives at most ONE role's email —
   * the first role that reaches it (QUEUED or SENT) wins; any later
   * cross-role copy to the same inbox is suppressed. Same-role copies
   * (e.g. two different status updates for the dealer) are never affected,
   * and templates without a role bucket (admin/ops/support) are exempt.
   */
  private async shouldSuppressCrossRoleEmail(input: {
    channel: EnumNotificationEventChannel;
    deliveryId?: string | null;
    toEmail?: string | null;
    templateCode?: string | null;
  }): Promise<boolean> {
    if (input.channel !== EnumNotificationEventChannel.EMAIL) return false;
    if (!input.deliveryId || !input.toEmail?.trim()) return false;

    const emailRole = this.classifyEmailRole(input.templateCode);
    if (!emailRole) return false;

    const siblings = await this.prisma.notificationEvent.findMany({
      where: {
        deliveryId: input.deliveryId,
        channel: EnumNotificationEventChannel.EMAIL,
        toEmail: { equals: input.toEmail.trim(), mode: "insensitive" },
        status: {
          in: [
            EnumNotificationEventStatus.QUEUED,
            EnumNotificationEventStatus.SENT,
          ],
        },
        templateCode: { not: null },
      },
      select: { templateCode: true },
    });

    return siblings.some((sibling) => {
      const siblingRole = this.classifyEmailRole(sibling.templateCode);
      return siblingRole !== null && siblingRole !== emailRole;
    });
  }

  async deliver(notificationEventId: string) {
    const event = await this.prisma.notificationEvent.findUnique({
      where: { id: notificationEventId },
      select: {
        id: true,
        channel: true,
        status: true,
        subject: true,
        body: true,
        toEmail: true,
        toPhone: true,
        payload: true,
      },
    });

    if (!event) {
      throw new Error("NotificationEvent not found");
    }

    if (event.status !== EnumNotificationEventStatus.QUEUED) {
      return;
    }

    try {
      if (event.channel === EnumNotificationEventChannel.EMAIL) {
        if (!event.toEmail) {
          throw new Error("toEmail is required for EMAIL notifications");
        }

        if (!this.mailService.isConfigured) {
          this.logger.warn(
            `Email delivery skipped (SMTP not configured): event=${event.id}, to=${event.toEmail}`
          );
          await this.prisma.notificationEvent.update({
            where: { id: event.id },
            data: {
              status: EnumNotificationEventStatus.FAILED,
              failedAt: new Date(),
              errorMessage: "SMTP not configured",
            },
          });
          return;
        }

        // Optional primary CTA — senders put actionUrl/actionLabel in the
        // event payload (persisted, so deferral is safe). The renderer adds
        // a button + a clickable copy-fallback link for it.
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        const actionUrl =
          typeof payload.actionUrl === "string" && payload.actionUrl.trim()
            ? payload.actionUrl.trim()
            : null;
        const actionLabel =
          typeof payload.actionLabel === "string" && payload.actionLabel.trim()
            ? payload.actionLabel.trim()
            : null;

        await this.mailService.sendMail({
          to: event.toEmail,
          subject: event.subject ?? "101 Drivers Notification",
          text: event.body ?? "",
          html: this.wrapSimpleHtml(
            event.subject ?? "Notification",
            event.body ?? "",
            actionUrl ? { url: actionUrl, label: actionLabel } : null
          ),
        });
      } else if (event.channel === EnumNotificationEventChannel.SMS) {
        if (!event.toPhone) {
          throw new Error("toPhone is required for SMS notifications");
        }

        throw new Error("SMS delivery is not implemented yet");
      }

      await this.prisma.notificationEvent.update({
        where: { id: event.id },
        data: {
          status: EnumNotificationEventStatus.SENT,
          sentAt: new Date(),
          failedAt: null,
          errorMessage: null,
        },
      });
    } catch (error) {
      await this.prisma.notificationEvent.update({
        where: { id: event.id },
        data: {
          status: EnumNotificationEventStatus.FAILED,
          failedAt: new Date(),
          errorMessage:
            error instanceof Error ? error.message : String(error),
        },
      });

      throw error;
    }
  }

  async notifyDeliveryCreated(input: {
    deliveryId: string;
    actorUserId?: string | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        serviceType: true,
        pickupAddress: true,
        dropoffAddress: true,
        trackingShareToken: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      "Customer";

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
      templateCode: "delivery-created",
      toEmail,
      subject: "Your delivery request has been created",
      body: [
        `Hi ${displayName},`,
        "",
        `Your delivery request has been created successfully.`,
        `Status: ${delivery.status}`,
        `Service: ${delivery.serviceType}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        delivery.trackingShareToken
          ? `Tracking token: ${delivery.trackingShareToken}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        serviceType: delivery.serviceType,
      },
    });
  }

  async notifyDeliveryReleased(input: {
    deliveryId: string;
    actorUserId?: string | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      "Customer";

    // Task 131: greet by FIRST name only ("Jake Buffett" -> "Jake").
    const firstName = displayName.trim().split(/\s+/)[0] || "Customer";

    // Task 131: friendly status line — every release path (private create,
    // business create, business draft promote) fires with the delivery
    // LISTED, so show the owner-approved copy instead of the raw enum.
    // Fall back to the raw status if a future path ever calls this in a
    // non-LISTED state, so the email never claims the wrong thing.
    const statusLine =
      delivery.status === "LISTED"
        ? "Listed — waiting for a driver"
        : String(delivery.status);

    // Task 139: ready-to-open WhatsApp deep link — the BASE link comes
    // from the admin-editable AppSetting (never hardcoded), and the
    // pre-filled message carries the pickup address so support instantly
    // knows which delivery the question is about. A settings-read failure
    // falls back to the default link instead of breaking the email.
    // WhatsApp ONLY in the email — social profiles stay an admin-side
    // setting and are never sent to customers.
    const waLink = await this.buildDeliveryContact(delivery.pickupAddress);

    const bodyLines = [
      `Hi ${firstName},`,
      "",
      "We received your delivery request. It's now open for drivers.",
      "",
      `Pickup: ${delivery.pickupAddress}`,
      "",
      `Drop-off: ${delivery.dropoffAddress}`,
      "",
      `Status: ${statusLine}`,
      "",
      "You'll get another text and email with the driver's name and phone number as soon as one accepts.",
      "",
      "Questions? Chat with us on WhatsApp — the link opens a chat with your pickup address already typed in:",
      waLink,
      "",
      "Or email info@101drivers.com",
    ];

    bodyLines.push("", "— 101 Drivers Inc");

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
      templateCode: "delivery-listed",
      toEmail,
      subject: "Your delivery request is in",
      body: bodyLines.join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
      },
    });
  }

  /**
   * Task 139: the ready-to-open WhatsApp deep link for customer delivery
   * emails. The base link is the admin-editable AppSetting value
   * (WHATSAPP_SUPPORT_SETTINGS.supportUrl, falling back to the shared
   * default when no admin has saved one yet); the pre-filled message
   * carries the delivery's pickup address, e.g.
   *   https://wa.me/14243132168?text=Hi%2C%20I%20have%20a%20question%20
   *   about%20my%20delivery%20request%20%28pickup%3A%20...%29
   * wrapSimpleHtml() turns the URL into a clickable <a> in the HTML part.
   *
   * A settings-read failure downgrades to the default WhatsApp link —
   * it must never break sending the delivery email.
   */
  private async buildDeliveryContact(
    pickupAddress: string | null
  ): Promise<string> {
    let supportUrl = DEFAULT_WHATSAPP_SUPPORT_URL;

    try {
      const row = await this.prisma.appSetting.findUnique({
        where: { key: WHATSAPP_SUPPORT_SETTINGS_KEY },
        select: { value: true },
      });

      const storedSupportUrl =
        row?.value &&
        typeof row.value === "object" &&
        typeof (row.value as { supportUrl?: unknown }).supportUrl === "string"
          ? ((row.value as { supportUrl: string }).supportUrl || "").trim()
          : "";

      if (storedSupportUrl) supportUrl = storedSupportUrl;
    } catch (error) {
      this.logger.warn(
        `Failed to read WHATSAPP_SUPPORT_SETTINGS for the delivery email; using default link: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    const pickupPart = pickupAddress?.trim()
      ? ` (pickup: ${pickupAddress.trim()})`
      : "";
    const message = `Hi, I have a question about my delivery request${pickupPart}`;

    return buildWhatsappDeepLink(supportUrl, message);
  }

  async notifyDriverBooked(input: {
    deliveryId: string;
    driverId: string;
    actorUserId?: string | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            user: {
              select: {
                id: true,
                email: true,
                fullName: true,
              },
            },
          },
        },
        assignments: {
          where: {
            driverId: input.driverId,
            unassignedAt: null,
          },
          take: 1,
          select: {
            driver: {
              select: {
                id: true,
                phone: true,
                user: {
                  select: {
                    fullName: true,
                    email: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      "Customer";

    const assignedDriver = delivery.assignments?.[0]?.driver;
    const driverName = assignedDriver?.user?.fullName ?? "Driver";

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.driverId,
      // The email is addressed to the CUSTOMER ("A driver booked YOUR
      // delivery") — the bell must land in the customer's inbox too.
      // Previously the "booked" keyword made the template-code heuristic
      // route the bell to the DRIVER, so the driver saw the dealer's
      // notification and the customer saw nothing.
      toUserId: delivery.customer?.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_BOOKED,
      templateCode: "delivery-booked",
      toEmail,
      subject: "Your delivery is booked — an independent driver booked it",
      body: [
        `Hi ${displayName},`,
        "",
        `${driverName} has booked your delivery request.`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        driverId: input.driverId,
        status: delivery.status,
      },
    });
  }

async notifyTripStarted(input: {
  deliveryId: string;
  driverId?: string;
  actorUserId?: string | null;
  trackingUrl: string;
  expiresAt?: Date | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      recipientEmail: true,
      recipientName: true,
      trackingShareToken: true,
      trackingShareExpiresAt: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: { unassignedAt: null },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  const assignedDriver = delivery.assignments?.[0]?.driver;
  const driverEmail = assignedDriver?.user?.email ?? null;
  const driverName = assignedDriver?.user?.fullName ?? "Driver";

  const linkButtonHtml = `<div style="margin: 20px 0;"><a href="${this.escapeHtml(input.trackingUrl)}" style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 16px;">Track Delivery</a></div>`;

  // CUSTOMER EMAIL
  if (customerEmail) {
    // Task 31: same admin-editable WhatsApp contact channel as the
    // delivery-listed email (Task 139) — a settings-read failure falls back
    // to the default link and must never block the trip-started email.
    const waLink = await this.buildDeliveryContact(delivery.pickupAddress);
    // Task 131 style: greet by FIRST name only ("Jake Buffett" -> "Jake").
    const customerFirstName =
      customerName.trim().split(/\s+/)[0] || "Customer";

    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.TRACKING_STARTED,
      templateCode: "trip-started-customer",
      toEmail: customerEmail,
      subject: "Your vehicle delivery is in progress",
      body: [
        `Hi ${customerFirstName},`,
        "",
        "The independent driver has started the trip. You can follow the vehicle live:",
        "",
        ...this.buildTripStartedTrackingLines({
          trackingUrl: input.trackingUrl,
          pickupAddress: delivery.pickupAddress,
          dropoffAddress: delivery.dropoffAddress,
          waLink,
        }),
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        trackingUrl: input.trackingUrl,
      },
    });
  }

  // RECIPIENT EMAIL
  if (delivery.recipientEmail) {
    const waLink = await this.buildDeliveryContact(delivery.pickupAddress);
    const recipientFirstName =
      (delivery.recipientName ?? "Recipient").trim().split(/\s+/)[0] ||
      "Recipient";

    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.TRACKING_STARTED,
      templateCode: "trip-started-recipient",
      toEmail: delivery.recipientEmail,
      subject: "Vehicle delivery tracking is now live",
      body: [
        `Hi ${recipientFirstName},`,
        "",
        "The vehicle delivery is now in progress. You can follow it live:",
        "",
        ...this.buildTripStartedTrackingLines({
          trackingUrl: input.trackingUrl,
          pickupAddress: delivery.pickupAddress,
          dropoffAddress: delivery.dropoffAddress,
          waLink,
        }),
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        trackingUrl: input.trackingUrl,
      },
    });
  }

  // DRIVER EMAIL — no tracking link, just a trip-started confirmation
  if (driverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      // The email goes to the DRIVER ("You have started your delivery") —
      // route the bell to the driver's user too. driverId was previously
      // never passed here, so the template-code heuristic fell through to
      // customerId and the CUSTOMER received the driver's "Trip started"
      // notification.
      driverId: assignedDriver?.id ?? null,
      toUserId: assignedDriver?.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.TRACKING_STARTED,
      templateCode: "trip-started-driver",
      toEmail: driverEmail,
      subject: "Trip started",
      body: [
        `Hi ${driverName},`,
        "",
        "You have started your delivery. Safe travels!",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
      },
    });
  }

  return true;
}

/**
 * Task 31: shared body lines for the two trip-started tracking emails
 * (customer + recipient). Replaces the cryptic "Link expires at: <ISO>"
 * line with plain-English rules that match actual behavior:
 *   - the link never expires mid-trip (the lifecycle service slides the
 *     24h housekeeping window forward while the delivery is ACTIVE),
 *   - tracking closes automatically on completion/cancellation,
 *   - if a page stops working mid-trip, the recipient can get a fresh
 *     link instantly by contacting us (ops mints one via the
 *     tracking-link API — no redeploy, no manual token fiddling).
 * wrapSimpleHtml() linkifies the tracking + WhatsApp URLs in the HTML part.
 */
private buildTripStartedTrackingLines(input: {
  trackingUrl: string;
  pickupAddress: string;
  dropoffAddress: string;
  waLink: string;
}): string[] {
  return [
    `Tracking link: ${input.trackingUrl}`,
    "",
    `Pickup: ${input.pickupAddress}`,
    `Drop-off: ${input.dropoffAddress}`,
    "",
    "About this tracking link:",
    "- It stays live for as long as the delivery is on the road.",
    "- Tracking closes automatically once the delivery is completed or cancelled.",
    "- If the page ever stops working while the delivery is still in progress, just reach out and we'll send you a fresh link right away.",
    "",
    "Questions? Chat with us on WhatsApp — the link opens a chat with your pickup address already typed in:",
    input.waLink,
    "",
    "Or email info@101drivers.com",
    "",
    "— 101 Drivers Inc",
  ];
}

/**
 * Task 32: resend the live tracking link — triggered by the admin
 * "Send Tracking Link" action on the admin delivery details page.
 * Emails the customer and the recipient with the fresh link and the same
 * plain-English rules as the trip-started email (never expires mid-trip,
 * closes on completion/cancel, fresh link on request). The driver is NOT
 * emailed — they already know the trip is theirs.
 *
 * Returns the list of addresses the email actually went to (empty when the
 * delivery has no email on file). One failing recipient must not block the
 * other — each send is best-effort and failures are logged.
 */
async notifyTrackingLinkResent(input: {
  deliveryId: string;
  actorUserId?: string | null;
  trackingUrl: string;
}): Promise<string[]> {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      recipientEmail: true,
      recipientName: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const waLink = await this.buildDeliveryContact(delivery.pickupAddress);
  const sentTo: string[] = [];

  const customerEmail =
    delivery.customer?.user?.email ?? delivery.customer?.contactEmail ?? null;
  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    try {
      await this.queueAndSend({
        actorUserId: input.actorUserId ?? null,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.TRACKING_STARTED,
        templateCode: "tracking-link-resent-customer",
        toEmail: customerEmail,
        subject: "Your 101 Drivers tracking link",
        body: [
          `Hi ${customerName.trim().split(/\s+/)[0] || "Customer"},`,
          "",
          "Here is the live tracking link for your delivery:",
          "",
          ...this.buildTripStartedTrackingLines({
            trackingUrl: input.trackingUrl,
            pickupAddress: delivery.pickupAddress,
            dropoffAddress: delivery.dropoffAddress,
            waLink,
          }),
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          status: delivery.status,
          trackingUrl: input.trackingUrl,
        },
      });
      sentTo.push(customerEmail);
    } catch (error) {
      this.logger.warn(
        `notifyTrackingLinkResent: customer email failed for delivery ${delivery.id}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  if (delivery.recipientEmail) {
    try {
      const recipientFirstName =
        (delivery.recipientName ?? "Recipient").trim().split(/\s+/)[0] ||
        "Recipient";

      await this.queueAndSend({
        actorUserId: input.actorUserId ?? null,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.TRACKING_STARTED,
        templateCode: "tracking-link-resent-recipient",
        toEmail: delivery.recipientEmail,
        subject: "Your vehicle tracking link",
        body: [
          `Hi ${recipientFirstName},`,
          "",
          "You can follow the vehicle delivery live here:",
          "",
          ...this.buildTripStartedTrackingLines({
            trackingUrl: input.trackingUrl,
            pickupAddress: delivery.pickupAddress,
            dropoffAddress: delivery.dropoffAddress,
            waLink,
          }),
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          status: delivery.status,
          trackingUrl: input.trackingUrl,
        },
      });
      sentTo.push(delivery.recipientEmail);
    } catch (error) {
      this.logger.warn(
        `notifyTrackingLinkResent: recipient email failed for delivery ${delivery.id}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  return sentTo;
}

/**
 * Notify the customer that their card was partially captured at trip start
 * (the non-refundable base fee). This closes the "surprise statement" gap —
 * previously the customer only learned about the base fee if they later
 * cancelled. Now they get an upfront email + in-app notification the moment
 * the driver starts the trip.
 *
 * Skips silently if no customer email is available.
 */
async notifyLockInCaptured(input: {
  deliveryId: string;
  actorUserId?: string | null;
  driverId?: string | null;
  /** The base fee amount captured (in dollars). */
  lockInAmount: number;
  /** Driver's share % at the time of lock-in. */
  driverSharePct?: number | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: {
          ...(input.driverId ? { driverId: input.driverId } : {}),
        },
        orderBy: { assignedAt: "desc" },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: {
                select: {
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    "Customer";

  const driverName =
    delivery.assignments?.[0]?.driver?.user?.fullName ?? "your driver";

  if (!customerEmail) {
    this.logger.debug(
      `notifyLockInCaptured: no customer email for delivery ${input.deliveryId}, skipping email`
    );
    return false;
  }

  const lockInAmount = Number(input.lockInAmount ?? 0);
  if (lockInAmount <= 0) {
    return false;
  }

  const bodyLines = [
    `Hi ${customerName},`,
    "",
    `${driverName} has started your delivery. The trip is now in progress.`,
    `Pickup: ${delivery.pickupAddress}`,
    `Drop-off: ${delivery.dropoffAddress}`,
    "",
    "Base fee captured",
    `A non-refundable base fee of $${lockInAmount.toFixed(2)} has been charged to your card. This compensates the driver for arriving and starting the trip.`,
    "The remaining balance will be charged when the delivery is completed. If the trip is cancelled after this point, the base fee is non-refundable.",
    "You can track the independent driver's progress in real time from your dashboard.",
  ];

  await this.queueAndSend({
    actorUserId: input.actorUserId ?? null,
    customerId: delivery.customerId,
    deliveryId: delivery.id,
    driverId: input.driverId ?? null,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.PAYMENT_CAPTURED,
    templateCode: "lock-in-captured-customer",
    toEmail: customerEmail,
    subject: `The independent driver has started — base fee of $${lockInAmount.toFixed(2)} captured`,
    body: bodyLines.join("\n"),
    payload: {
      deliveryId: delivery.id,
      status: delivery.status,
      lockInCaptured: true,
      lockInAmount,
      driverSharePct: input.driverSharePct ?? null,
    },
  });

  return true;
}

async notifyTripCompleted(input: {
  deliveryId: string;
  actorUserId?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      recipientEmail: true,
      recipientName: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.TRACKING_STOPPED,
      templateCode: "trip-completed-customer",
      toEmail: customerEmail,
      subject: "Your vehicle delivery is complete",
      body: [
        `Hi ${customerName},`,
        "",
        "Your vehicle delivery has been completed.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
      },
    });
  }

  if (delivery.recipientEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.TRACKING_STOPPED,
      templateCode: "trip-completed-recipient",
      toEmail: delivery.recipientEmail,
      subject: "Vehicle delivery is complete",
      body: [
        `Hi ${delivery.recipientName ?? "Recipient"},`,
        "",
        "The vehicle delivery has been completed.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
      },
    });
  }

  // ── Schedule a follow-up email ~18 hours later reminding to rate/tip ──
  if (customerEmail) {
    const deliveryId = delivery.id;
    const name = customerName;
    const email = customerEmail;
    // 18 hours = 64,800,000 ms — within the 12-24h window requested
    setTimeout(async () => {
      try {
        // Check if already rated before sending reminder
        const existingRating = await this.prisma.deliveryRating.findFirst({
          where: { deliveryId },
        });
        if (existingRating) return; // already rated, skip reminder

        await this.mailService.sendMail({
          to: email,
          subject: "How was your delivery? Rate your independent driver",
          html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111; max-width: 480px; margin: 0 auto;">
              <div style="text-align: center; margin-bottom: 24px;">
                <div style="font-size: 24px; font-weight: 800; color: #111;">101 Drivers</div>
              </div>
              <p style="font-size: 16px;">Hi ${name},</p>
              <p style="font-size: 16px;">Your delivery was completed yesterday. We'd love to hear how it went!</p>
              <p style="font-size: 16px;">Your feedback helps us maintain quality and helps drivers improve.</p>
              <div style="text-align: center; margin: 32px 0;">
                <a href="https://101drivers.com"
                   style="display: inline-block; padding: 14px 32px; background: #111; color: #fff; text-decoration: none; border-radius: 12px; font-size: 16px; font-weight: 700;">
                  Go to 101 Drivers to Rate
                </a>
              </div>
              <p style="font-size: 13px; color: #888; margin-top: 24px;">
                You can rate your driver from the delivery details page in your dashboard.
              </p>
            </div>
          `,
        });
        this.logger.log(`Rating reminder email sent for delivery ${deliveryId}`);
      } catch (err: any) {
        this.logger.warn(`Failed to send rating reminder for ${deliveryId}: ${err.message}`);
      }
    }, 18 * 60 * 60 * 1000);
  }

  return true;
}
  async notifyScheduleChangeRequested(input: {
    deliveryId: string;
    actorUserId?: string | null;
    requestedByRole?: EnumScheduleChangeRequestRequestedByRole | null;
    reason?: string | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        dropoffWindowStart: true,
        dropoffWindowEnd: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const requestedByRoleLabel = input.requestedByRole
      ? String(input.requestedByRole).replaceAll("_", " ")
      : "Unknown";

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.SCHEDULE_CHANGE_REQUESTED,
      templateCode: "schedule-change-requested",
      toEmail,
      subject: "Schedule change requested for your delivery",
      body: [
        `Hi ${displayName},`,
        "",
        `A schedule change has been requested for your delivery.`,
        `Requested by: ${requestedByRoleLabel}`,
        input.reason ? `Reason: ${input.reason}` : "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Current pickup window: ${this.formatWindow(
          delivery.pickupWindowStart,
          delivery.pickupWindowEnd
        )}`,
        `Current drop-off window: ${this.formatWindow(
          delivery.dropoffWindowStart,
          delivery.dropoffWindowEnd
        )}`,
        `Status: ${delivery.status}`,
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        requestedByRole: input.requestedByRole ?? null,
        reason: input.reason ?? null,
      },
    });
  }

  async notifyScheduleChangeDecided(input: {
    deliveryId: string;
    actorUserId?: string | null;
    outcome: "APPROVED" | "DECLINED" | "CANCELLED";
    decisionNote?: string | null;
    requestedByUserId?: string | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        dropoffWindowStart: true,
        dropoffWindowEnd: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const templateCode =
      input.outcome === "APPROVED"
        ? "schedule-change-approved"
        : input.outcome === "DECLINED"
        ? "schedule-change-declined"
        : "schedule-change-cancelled";

    const subject =
      input.outcome === "APPROVED"
        ? "Your schedule change was approved"
        : input.outcome === "DECLINED"
        ? "Your schedule change was declined"
        : "Your schedule change was cancelled";

    const intro =
      input.outcome === "APPROVED"
        ? "The requested schedule change has been approved."
        : input.outcome === "DECLINED"
        ? "The requested schedule change has been declined."
        : "The pending schedule change has been cancelled.";

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.SCHEDULE_CHANGE_DECIDED,
      templateCode,
      toEmail,
      subject,
      body: [
        `Hi ${displayName},`,
        "",
        intro,
        input.decisionNote ? `Note: ${input.decisionNote}` : "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Pickup window: ${this.formatWindow(
          delivery.pickupWindowStart,
          delivery.pickupWindowEnd
        )}`,
        `Drop-off window: ${this.formatWindow(
          delivery.dropoffWindowStart,
          delivery.dropoffWindowEnd
        )}`,
        `Status: ${delivery.status}`,
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        outcome: input.outcome,
        decisionNote: input.decisionNote ?? null,
        requestedByUserId: input.requestedByUserId ?? null,
      },
    });
  }

  async notifyDeliveryExpired(input: {
    deliveryId: string;
    reason: "pickup_window_passed" | "draft_stale_7_days" | "quoted_stale_48_hours";
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyDeliveryExpired: delivery ${input.deliveryId} not found, skipping`
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const reasonMessages: Record<string, string> = {
      pickup_window_passed:
        "The pickup window for your delivery has passed without an independent driver booking it. Your delivery has been automatically expired. You can create a new delivery with an updated schedule at any time.",
      draft_stale_7_days:
        "Your delivery draft has been inactive for over 7 days and has been automatically expired. You can create a new delivery at any time.",
      quoted_stale_48_hours:
        "Your quoted delivery was not listed on the marketplace within 48 hours and has been automatically expired. You can create a new delivery to get a fresh quote.",
    };

    const reasonMessage = reasonMessages[input.reason] ?? "Your delivery has expired.";

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
      templateCode: "delivery-expired",
      toEmail,
      subject: "Your delivery has expired",
      body: [
        `Hi ${displayName},`,
        "",
        reasonMessage,
        "",
        delivery.pickupAddress ? `Pickup: ${delivery.pickupAddress}` : null,
        delivery.dropoffAddress ? `Drop-off: ${delivery.dropoffAddress}` : null,
        delivery.pickupWindowStart
          ? `Pickup window: ${this.formatWindow(
              delivery.pickupWindowStart,
              delivery.pickupWindowEnd
            )}`
          : null,
        "Status: EXPIRED",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        reason: input.reason,
        status: "EXPIRED",
      },
    });
  }

  /**
   * Notify dealer and admin that an ACTIVE delivery has been stale for 24+ hours.
   * Flag-only — no status change. Humans decide what to do.
   */
  async notifyStaleActiveDelivery(input: {
    deliveryId: string;
    hoursStale: number;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        updatedAt: true,
        assignments: {
          where: { unassignedAt: null },
          orderBy: { assignedAt: "desc" },
          take: 1,
          select: {
            driverId: true,
            driver: {
              select: {
                user: { select: { email: true, fullName: true } },
              },
            },
          },
        },
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: { select: { email: true, fullName: true } },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyStaleActiveDelivery: delivery ${input.deliveryId} not found, skipping`
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const driverName =
      delivery.assignments?.[0]?.driver?.user?.fullName ?? "Unknown";

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
      templateCode: "stale-active-delivery",
      toEmail,
      subject: `Action needed: Delivery has been active for ${Math.floor(input.hoursStale)}+ hours`,
      body: [
        `Hi ${displayName},`,
        "",
        `One of your deliveries has been in Active status for over ${Math.floor(input.hoursStale)} hours without being completed. This may indicate an issue with the delivery.`,
        "",
        "You can close the delivery or revert it to Listed from your dashboard.",
        "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Driver: ${driverName}`,
        `Status: ACTIVE (stale)`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        reason: "stale_active",
        status: "ACTIVE",
        hoursStale: input.hoursStale,
      },
    });
  }

  /**
   * Notify dealer that a BOOKED delivery was reverted to LISTED
   * because the pickup window passed without the driver starting the trip.
   */
  async notifyDeliveryRevertedToListed(input: {
    deliveryId: string;
    reason: "pickup_window_passed";
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        pickupWindowStart: true,
        pickupWindowEnd: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: { select: { email: true, fullName: true } },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyDeliveryRevertedToListed: delivery ${input.deliveryId} not found, skipping`
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
      templateCode: "delivery-reverted-to-listed",
      toEmail,
      subject: "Delivery reverted: Driver did not start the trip",
      body: [
        `Hi ${displayName},`,
        "",
        "A booked delivery has been automatically reverted to Listed because the driver did not start the trip before the pickup window ended. The delivery is now available for other drivers on the board.",
        "",
        "If you'd like to close this delivery instead, you can do so from your dashboard.",
        "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        delivery.pickupWindowStart
          ? `Pickup window: ${this.formatWindow(
              delivery.pickupWindowStart,
              delivery.pickupWindowEnd
            )}`
          : null,
        "Status: LISTED",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        reason: input.reason,
        fromStatus: "BOOKED",
        toStatus: "LISTED",
      },
    });
  }

  /**
   * Notify customer that their card has been authorized (funds held).
   * Triggered when Stripe confirms the payment method on a manual-capture PaymentIntent.
   */
  async notifyPaymentAuthorized(input: {
    deliveryId: string;
    amount: number;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyPaymentAuthorized: delivery ${input.deliveryId} not found, skipping`
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const deliveryRef = delivery.id.slice(-6).toUpperCase();

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_AUTHORIZED,
      templateCode: "payment-authorized",
      toEmail,
      subject: `Payment Confirmed — ${amountStr} held for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        `Your card has been successfully authorized for ${amountStr}.`,
        "Funds will be held until your delivery is completed, at which point they will be charged.",
        "",
        "No further action is needed from you. The driver can now begin the delivery.",
        "",
        `Delivery: #${deliveryRef}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Amount: ${amountStr}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        amount: input.amount,
        status: delivery.status,
      },
    });
  }

  /**
   * Notify customer that their payment has been captured (card charged).
   * Acts as the payment receipt. Triggered when delivery completes and funds are captured.
   */
  async notifyPaymentCaptured(input: {
    deliveryId: string;
    amount: number;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyPaymentCaptured: delivery ${input.deliveryId} not found, skipping`
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const deliveryRef = delivery.id.slice(-6).toUpperCase();

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_CAPTURED,
      templateCode: "payment-receipt",
      toEmail,
      subject: `Payment Receipt — ${amountStr} charged for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        `Your delivery is complete and your card has been charged ${amountStr}.`,
        "",
        "---",
        "Payment Receipt",
        `Delivery: #${deliveryRef}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Amount Charged: ${amountStr}`,
        `Date: ${new Date().toISOString()}`,
        "Status: Completed",
        "---",
        "",
        "Thank you for choosing 101 Drivers! If you have any questions about this charge, please contact support.",
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        amount: input.amount,
        status: delivery.status,
      },
    });
  }

  /**
   * Notify driver that their payout has landed in their Stripe Connect account.
   * Triggered by the `transfer.paid` webhook when Stripe confirms the transfer
   * from the platform balance → driver's Connect account balance.
   *
   * This is the moment the driver actually "has" the money (in their Connect
   * balance — they still need to pull it to their bank via instant/standard payout).
   */
  async notifyDriverPayoutPaid(input: {
    deliveryId: string | null;
    driverId: string;
    amount: number;
    payoutType: "LOCK_IN_FEE" | "TRIP_COMPLETION" | "REFERRAL_REFERRER" | "REFERRAL_REFERRED";
    transferId: string;
  }) {
    // For referral payouts (no delivery), skip the delivery lookup.
    const delivery = input.deliveryId
      ? await this.prisma.deliveryRequest.findUnique({
          where: { id: input.deliveryId },
          select: {
            id: true,
            pickupAddress: true,
            dropoffAddress: true,
          },
        })
      : null;

    const driver = await this.prisma.driver.findUnique({
      where: { id: input.driverId },
      select: {
        id: true,
        user: { select: { email: true, fullName: true } },
      },
    });

    if ((!input.deliveryId || !delivery) || !driver) {
      // For referral payouts (no delivery), only require the driver.
      if (input.deliveryId && !delivery) {
        this.logger.warn(
          `notifyDriverPayoutPaid: delivery ${input.deliveryId} or driver ${input.driverId} not found, skipping`,
        );
        return null;
      }
      if (!driver) {
        this.logger.warn(
          `notifyDriverPayoutPaid: driver ${input.driverId} not found, skipping`,
        );
        return null;
      }
    }

    const toEmail = driver.user?.email;
    if (!toEmail) {
      this.logger.warn(
        `notifyDriverPayoutPaid: driver ${input.driverId} has no email, skipping`,
      );
      return null;
    }

    const displayName = driver.user?.fullName || "Driver";
    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    // For referral payouts (no delivery), use a generic ref + label.
    const deliveryRef = delivery?.id?.slice(-6).toUpperCase() ?? "N/A";
    const payoutLabel =
      input.payoutType === "LOCK_IN_FEE"
        ? "lock-in fee (trip started)"
        : input.payoutType === "REFERRAL_REFERRER"
          ? "referral tier reward"
          : input.payoutType === "REFERRAL_REFERRED"
            ? "referral signup reward"
            : "trip completion payout";

    // Build the payout detail lines — for referral payouts, we don't
    // have pickup/dropoff so we use a different set of details.
    const isReferralPayout =
      input.payoutType === "REFERRAL_REFERRER" ||
      input.payoutType === "REFERRAL_REFERRED";

    const detailLines = isReferralPayout
      ? [
          `Amount: ${amountStr}`,
          `Type: ${payoutLabel}`,
          `Stripe Transfer ID: ${input.transferId}`,
          `Date: ${new Date().toISOString()}`,
        ]
      : [
          `Delivery: #${deliveryRef}`,
          `Pickup: ${delivery?.pickupAddress ?? "N/A"}`,
          `Drop-off: ${delivery?.dropoffAddress ?? "N/A"}`,
          `Amount: ${amountStr}`,
          `Type: ${payoutLabel}`,
          `Stripe Transfer ID: ${input.transferId}`,
          `Date: ${new Date().toISOString()}`,
        ];

    return this.queueAndSend({
      driverId: driver.id,
      deliveryId: delivery?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DRIVER_PAYOUT_PAID,
      templateCode: "driver-payout-paid",
      toEmail,
      subject: isReferralPayout
        ? `Referral reward received — ${amountStr}`
        : `Payout received — ${amountStr} for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        isReferralPayout
          ? `Good news — your ${payoutLabel} of ${amountStr} has been transferred to your Stripe Connect account.`
          : `Good news — your ${payoutLabel} of ${amountStr} has been transferred to your Stripe Connect account.`,
        "",
        "The funds are now in your Connect balance. You can pull them to your bank account from your driver wallet page (instant payout arrives in minutes, standard payout takes 1-2 business days).",
        "",
        "---",
        "Payout Details",
        ...detailLines,
        "---",
        "",
        "Thank you for driving with 101 Drivers!",
      ].join("\n"),
      payload: {
        deliveryId: delivery?.id ?? null,
        driverId: driver.id,
        amount: input.amount,
        transferId: input.transferId,
        payoutType: input.payoutType,
      },
    });
  }

  /**
   * Notify a driver that a referral bonus has been ADDED TO THEIR BALANCE.
   *
   * Fired at the moment a referral DriverPayout row is created as ELIGIBLE
   * (born-eligible referral payouts): the money is verified, owed, and now
   * sits in the driver's available balance — they can cash it out anytime
   * from the wallet (free withdrawal or instant payout).
   *
   * This is NOT the "transfer initiated/paid" email — those fire later,
   * when the driver actually cashes out and Stripe moves the money.
   */
  async notifyDriverReferralBonusEarned(input: {
    driverId: string;
    /** Bonus amount in DOLLARS. */
    amount: number;
    /** Human label of why they earned it, e.g. "per-delivery referral reward". */
    source: string;
    referralId?: string | null;
    deliveryId?: string | null;
  }) {
    const driver = await this.prisma.driver.findUnique({
      where: { id: input.driverId },
      select: {
        id: true,
        user: { select: { email: true, fullName: true } },
      },
    });

    if (!driver) {
      this.logger.warn(
        `notifyDriverReferralBonusEarned: driver ${input.driverId} not found, skipping`,
      );
      return null;
    }

    const toEmail = driver.user?.email;
    if (!toEmail) {
      this.logger.warn(
        `notifyDriverReferralBonusEarned: driver ${input.driverId} has no email, skipping`,
      );
      return null;
    }

    const displayName = driver.user?.fullName || "Driver";
    const amountStr = `$${Number(input.amount).toFixed(2)}`;

    return this.queueAndSend({
      driverId: driver.id,
      deliveryId: input.deliveryId ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DRIVER_REFERRAL_BONUS_EARNED,
      templateCode: "driver-referral-bonus-earned",
      toEmail,
      subject: `Referral bonus earned — ${amountStr} added to your balance`,
      body: [
        `Hi ${displayName},`,
        "",
        `Great news — you earned a ${amountStr} referral bonus!`,
        "",
        `Reason: ${input.source}.`,
        "",
        "The bonus has been added to your available balance and is ready to",
        "cash out right now from your driver wallet:",
        "  • Standard withdrawal — free, arrives in 1-2 business days",
        "  • Instant payout — arrives in minutes for a small fee",
        "",
        "Thank you for growing the 101 Drivers community!",
      ].join("\n"),
      payload: {
        driverId: driver.id,
        amount: input.amount,
        source: input.source,
        referralId: input.referralId ?? null,
        deliveryId: input.deliveryId ?? null,
      },
    });
  }

  /**
   * Notify a CUSTOMER that a referral credit was added to their account.
   * Fired by ReferralTriggerService whenever a ReferralCredit row is
   * created (per-delivery referrer rewards, one-time business/residential
   * rewards, referred-customer bonuses). Callers MUST treat this as
   * non-fatal (guard + try/catch) — a failed email must never break the
   * referral flow that just created the credit.
   */
  async notifyCustomerReferralCreditEarned(input: {
    customerId: string;
    /** Credit amount in CENTS. */
    amountCents: number;
    /** Human label of why they earned it, e.g. "referral reward". */
    source: string;
    referralId?: string | null;
    deliveryId?: string | null;
  }) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: input.customerId },
      select: {
        id: true,
        customerType: true,
        user: { select: { id: true, email: true, fullName: true } },
      },
    });

    if (!customer) {
      this.logger.warn(
        `notifyCustomerReferralCreditEarned: customer ${input.customerId} not found, skipping`,
      );
      return null;
    }

    const toEmail = customer.user?.email;
    if (!toEmail) {
      this.logger.warn(
        `notifyCustomerReferralCreditEarned: customer ${input.customerId} has no email, skipping`,
      );
      return null;
    }

    const displayName = customer.user?.fullName || "there";
    const amountStr = `$${(Number(input.amountCents) / 100).toFixed(2)}`;
    const howLine =
      customer.customerType === "BUSINESS"
        ? "We'll apply it automatically as a discount on your next weekly invoice."
        : "We'll refund it automatically to your card after your next completed delivery.";

    return this.queueAndSend({
      customerId: customer.id,
      toUserId: customer.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.CUSTOMER_REFERRAL_CREDIT_EARNED,
      templateCode: "customer-referral-credit-earned",
      toEmail,
      subject: `Referral reward earned — ${amountStr} credit added`,
      body: [
        `Hi ${displayName},`,
        "",
        `Great news — you earned a ${amountStr} referral credit!`,
        "",
        `Reason: ${input.source}.`,
        "",
        howLine,
        "",
        "Refer more drivers and customers from your referral page to earn more.",
        "",
        "Thank you for growing the 101 Drivers community!",
      ].join("\n"),
      payload: {
        customerId: customer.id,
        amountCents: input.amountCents,
        source: input.source,
        referralId: input.referralId ?? null,
        deliveryId: input.deliveryId ?? null,
      },
    });
  }

  /**
   * Notify a CUSTOMER that their referral credit's money is ON ITS WAY:
   *   - prepaid (personal): refunded to their card as a statement credit
   *   - postpaid (business): applied as a discount line on the weekly invoice
   * Fired by ReferralCreditApplicationService AFTER the Stripe side
   * (refund / negative InvoiceItem) succeeds and the credits are marked
   * APPLIED. Callers MUST treat this as non-fatal (guard + try/catch).
   */
  async notifyCustomerReferralCreditApplied(input: {
    customerId: string;
    /** Applied amount in CENTS. */
    amountCents: number;
    /** How the money reaches the customer. */
    method: "CARD_REFUND" | "INVOICE_CREDIT";
    deliveryId?: string | null;
  }) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: input.customerId },
      select: {
        id: true,
        user: { select: { id: true, email: true, fullName: true } },
      },
    });

    if (!customer) {
      this.logger.warn(
        `notifyCustomerReferralCreditApplied: customer ${input.customerId} not found, skipping`,
      );
      return null;
    }

    const toEmail = customer.user?.email;
    if (!toEmail) {
      this.logger.warn(
        `notifyCustomerReferralCreditApplied: customer ${input.customerId} has no email, skipping`,
      );
      return null;
    }

    const displayName = customer.user?.fullName || "there";
    const amountStr = `$${(Number(input.amountCents) / 100).toFixed(2)}`;
    const isCard = input.method === "CARD_REFUND";

    return this.queueAndSend({
      customerId: customer.id,
      toUserId: customer.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.CUSTOMER_REFERRAL_CREDIT_APPLIED,
      templateCode: isCard
        ? "customer-referral-credit-refunded"
        : "customer-referral-credit-invoiced",
      toEmail,
      subject: isCard
        ? `Referral reward paid — ${amountStr} refunded to your card`
        : `Referral reward applied — ${amountStr} off your weekly invoice`,
      body: isCard
        ? [
            `Hi ${displayName},`,
            "",
            `Your ${amountStr} referral credit has been refunded to the card`,
            "you paid with for your recent delivery.",
            "",
            "It will appear on your card statement within 5-10 business days,",
            "depending on your bank.",
            "",
            "Thank you for growing the 101 Drivers community!",
          ].join("\n")
        : [
            `Hi ${displayName},`,
            "",
            `Your ${amountStr} referral credit has been applied as a discount on`,
            'your upcoming weekly invoice — look for the "Referral rewards credit"',
            "line item.",
            "",
            "Thank you for growing the 101 Drivers community!",
          ].join("\n"),
      payload: {
        customerId: customer.id,
        amountCents: input.amountCents,
        method: input.method,
        deliveryId: input.deliveryId ?? null,
      },
    });
  }

  /**
   * Notify driver that a payout transfer failed.
   * Triggered by the `transfer.failed` webhook.
   */
  async notifyDriverPayoutFailed(input: {
    deliveryId: string | null;
    driverId: string;
    amount: number;
    transferId: string;
    failureReason?: string;
  }) {
    // For referral payouts (no delivery), skip the delivery lookup.
    const delivery = input.deliveryId
      ? await this.prisma.deliveryRequest.findUnique({
          where: { id: input.deliveryId },
          select: { id: true, pickupAddress: true, dropoffAddress: true },
        })
      : null;
    const driver = await this.prisma.driver.findUnique({
      where: { id: input.driverId },
      select: {
        id: true,
        user: { select: { email: true, fullName: true } },
      },
    });

    if ((input.deliveryId && !delivery) || !driver) {
      this.logger.warn(
        `notifyDriverPayoutFailed: delivery ${input.deliveryId ?? "null"} or driver ${input.driverId} not found, skipping`,
      );
      return null;
    }

    const toEmail = driver.user?.email;
    if (!toEmail) return null;

    const displayName = driver.user?.fullName || "Driver";
    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const deliveryRef = delivery?.id?.slice(-6).toUpperCase() ?? "N/A";
    const isReferralPayout = !input.deliveryId;

    return this.queueAndSend({
      driverId: driver.id,
      deliveryId: delivery?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DRIVER_PAYOUT_FAILED,
      templateCode: "driver-payout-failed",
      toEmail,
      subject: isReferralPayout
        ? `Payout failed — ${amountStr}`
        : `Payout failed — ${amountStr} for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        isReferralPayout
          ? `A referral reward payout of ${amountStr} could not be completed.`
          : `A payout of ${amountStr} for delivery #${deliveryRef} could not be completed.`,
        "",
        `Reason: ${input.failureReason || "Unknown error"}`,
        "",
        "Our team has been notified and will reach out within 1 business day to resolve this. If you have questions, please contact support.",
        "",
        "---",
        "Payout Details",
        ...(isReferralPayout
          ? [
              `Amount: ${amountStr}`,
              `Stripe Transfer ID: ${input.transferId}`,
            ]
          : [
              `Delivery: #${deliveryRef}`,
              `Pickup: ${delivery?.pickupAddress ?? "N/A"}`,
              `Drop-off: ${delivery?.dropoffAddress ?? "N/A"}`,
              `Amount: ${amountStr}`,
              `Stripe Transfer ID: ${input.transferId}`,
            ]),
        "---",
      ].join("\n"),
      payload: {
        deliveryId: delivery?.id ?? null,
        driverId: driver.id,
        amount: input.amount,
        transferId: input.transferId,
        failureReason: input.failureReason,
      },
    });
  }

  // ── Task 19: money-visibility alerts to ADMINS ────────────────────
  //
  // Three admin-facing notifications that close the "we didn't know money
  // moved" gaps the owner hit in production:
  //   1. notifyAdminsRefundProcessed   — a refund COMPLETED (webhook or
  //      reconciler). Previously a refund only updated the Payment row;
  //      nobody was told, and if the webhook was lost nothing happened
  //      at all until someone noticed the missing REFUNDED badge.
  //   2. notifyAdminsPayoutRunFailed   — the weekly sweep finished with
  //      FAILED batches or balance-skipped drivers. Previously the only
  //      trace was the PayoutSweepRun report page; no email, no bell.
  //   3. notifyAdminsPlatformPayout    — Stripe swept platform money to
  //      the company bank (payout.paid / payout.failed). Previously the
  //      ONLY untracked money rail: invisible to our app entirely.

  /** Look up every admin user — shared by the three methods below. */
  private async adminRecipients(): Promise<
    { id: string; email: string | null; fullName: string | null; username: string | null }[]
  > {
    return this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });
  }

  /**
   * Notify all admins that a customer refund COMPLETED — i.e. the
   * charge.refunded webhook (or reconciler) actually applied the state
   * transition: Payment now carries refundedAmountCents / refundStatus /
   * REFUNDED (full) and a proportional driver clawback was queued.
   *
   * Fired with source = "webhook" on the normal path, or "reconciler"
   * when the sweep had to pull the charge from Stripe because the webhook
   * never arrived — the reconciler variant tells admins to check
   * Stripe → Developers → Webhooks, which is the real root cause.
   */
  async notifyAdminsRefundProcessed(input: {
    paymentId: string;
    deliveryId?: string | null;
    refundAmount: number;
    refundedToDate: number;
    totalAmount: number;
    isFullRefund: boolean;
    refundId?: string | null;
    refundedBy?: string | null;
    adminNote?: string | null;
    source: "webhook" | "reconciler";
  }) {
    const admins = await this.adminRecipients();
    if (admins.length === 0) {
      this.logger.warn(
        "notifyAdminsRefundProcessed: no admin users found in DB, skipping",
      );
      return;
    }

    const deliveryRef = input.deliveryId
      ? `#${input.deliveryId.slice(-6).toUpperCase()}`
      : "(no delivery)";
    const amountStr = `$${Number(input.refundAmount).toFixed(2)}`;
    const totalStr = `$${Number(input.totalAmount).toFixed(2)}`;
    const toDateString = `$${Number(input.refundedToDate).toFixed(2)}`;
    const byLine = input.refundedBy ? ` Processed by ${input.refundedBy}.` : "";
    const noteLine = input.adminNote ? ` Reason: "${input.adminNote}".` : "";
    const sourceLine =
      input.source === "reconciler"
        ? " Confirmed via the refund reconciliation sweep — the Stripe charge.refunded webhook for this refund was NOT received. Please check Stripe Dashboard → Developers → Webhooks endpoint health."
        : "";

    const subject = `Refund completed — ${amountStr} for delivery ${deliveryRef}`;
    const body = [
      "Refund completed on Stripe.",
      "",
      `Delivery: ${deliveryRef}`,
      `Refunded this time: ${amountStr} (${input.isFullRefund ? "FULL" : "PARTIAL"} refund)`,
      `Refunded to date: ${toDateString} of ${totalStr}`,
      `Stripe refund ID: ${input.refundId ?? "n/a"}`,
      "",
      `The payment record now carries the refund state (the delivery page and the payments report show the Refunded badge with date).${byLine}${noteLine}`,
      input.isFullRefund
        ? "A proportional clawback adjustment was created against the driver's payout."
        : "A proportional clawback adjustment (refund share) was created against the driver's payout.",
      sourceLine,
    ]
      .filter(Boolean)
      .join("\n");

    for (const admin of admins) {
      await this.queueAndSend({
        actorUserId: admin.id,
        toUserId: admin.id,
        deliveryId: input.deliveryId ?? null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.PAYMENT_REFUNDED,
        templateCode: "admin-refund-processed",
        toEmail: admin.email,
        subject,
        body,
        payload: {
          paymentId: input.paymentId,
          deliveryId: input.deliveryId ?? null,
          refundAmount: input.refundAmount,
          refundedToDate: input.refundedToDate,
          totalAmount: input.totalAmount,
          isFullRefund: input.isFullRefund,
          refundId: input.refundId ?? null,
          refundedBy: input.refundedBy ?? null,
          adminNote: input.adminNote ?? null,
          source: input.source,
        },
      });
    }
  }

  /**
   * Notify all admins that a weekly sweep run finished with FAILED batches
   * and/or drivers skipped because the platform Stripe balance could not
   * cover their batch. Includes the actual Stripe failure text and the
   * two remediations: enable manual payouts (Dashboard link) and the
   * admin re-run endpoint.
   */
  async notifyAdminsPayoutRunFailed(input: {
    runId: string | null;
    trigger: "CRON" | "MANUAL";
    failed: { driverId: string; driverName?: string | null; amount: number; reason: string }[];
    balanceSkipped: { driverId: string; driverName?: string | null; amount: number }[];
    availableBalanceUsd?: number | null;
  }) {
    const admins = await this.adminRecipients();
    if (admins.length === 0) return;

    const runRef = input.runId ? input.runId.slice(-6).toUpperCase() : "n/a";
    const lines: string[] = [];

    if (input.failed.length > 0) {
      lines.push(
        `${input.failed.length} driver payout${input.failed.length === 1 ? "" : "s"} FAILED this run:`,
      );
      for (const f of input.failed) {
        lines.push(
          `• ${f.driverName || f.driverId} — $${Number(f.amount).toFixed(2)}: ${f.reason}`,
        );
      }
      lines.push("");
    }

    if (input.balanceSkipped.length > 0) {
      const skippedTotal = input.balanceSkipped.reduce((s, d) => s + d.amount, 0);
      lines.push(
        `${input.balanceSkipped.length} driver${input.balanceSkipped.length === 1 ? "" : "s"} SKIPPED — the platform Stripe balance could not cover their batch ($${skippedTotal.toFixed(2)} needed):`,
      );
      for (const d of input.balanceSkipped) {
        lines.push(`• ${d.driverName || d.driverId} — $${Number(d.amount).toFixed(2)}`);
      }
      lines.push("");
      if (input.availableBalanceUsd != null) {
        lines.push(
          `Available platform balance at sweep start: $${input.availableBalanceUsd.toFixed(2)}.`,
        );
      }
      lines.push(
        "Most likely cause: Stripe's automatic payouts swept the available balance to the company bank before this run. Fix once in Stripe Dashboard → Settings → Balance → Payout schedule → set to Manual, then re-run:",
      );
      lines.push(
        "POST /driverPayouts/admin/process-weekly-payouts (or the Re-run button on the sweep run page).",
      );
      lines.push("");
    }

    if (lines.length === 0) return;

    lines.push(
      "Affected balances were automatically restored to ELIGIBLE — drivers are still owed their money and will be picked up by the next sweep or a manual re-run.",
    );

    const subject = `Driver payout sweep ${input.failed.length > 0 ? "failed" : "skipped"} for ${input.failed.length + input.balanceSkipped.length} driver(s) — run #${runRef}`;

    for (const admin of admins) {
      await this.queueAndSend({
        actorUserId: admin.id,
        toUserId: admin.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_PAYOUT_RUN_FAILED,
        templateCode: "admin-payout-run-failed",
        toEmail: admin.email,
        subject,
        body: lines.join("\n"),
        payload: {
          runId: input.runId,
          trigger: input.trigger,
          failedCount: input.failed.length,
          balanceSkippedCount: input.balanceSkipped.length,
          availableBalanceUsd: input.availableBalanceUsd ?? null,
        },
      });
    }
  }

  /**
   * Notify all admins that Stripe moved platform money to/from the company
   * bank account (payout.paid / payout.failed webhooks). This is the rail
   * that used to be completely invisible: Stripe's automatic payouts sweep
   * the balance to the bank, and until now our app had no idea.
   */
  async notifyAdminsPlatformPayout(input: {
    payoutId: string;
    status: "PAID" | "FAILED" | string;
    amount: number;
    currency: string;
    method?: string | null;
    arrivalDate?: string | null;
    failureMessage?: string | null;
    automatic?: boolean | null;
  }) {
    const admins = await this.adminRecipients();
    if (admins.length === 0) return;

    const amountStr = `$${Number(input.amount).toFixed(2)} ${input.currency.toUpperCase()}`;
    const isFailed = input.status === "FAILED";
    const subject = isFailed
      ? `Stripe bank payout FAILED — ${amountStr} (po_${input.payoutId.slice(-8)})`
      : `Stripe paid out ${amountStr} to the company bank (po_${input.payoutId.slice(-8)})`;

    const body = [
      isFailed
        ? "A Stripe payout TO YOUR BANK ACCOUNT failed."
        : "Stripe moved platform money to the company bank account.",
      "",
      `Stripe payout ID: ${input.payoutId}`,
      `Amount: ${amountStr}`,
      `Status: ${input.status}`,
      input.method ? `Destination: ${input.method}` : null,
      input.arrivalDate ? `Expected arrival: ${input.arrivalDate}` : null,
      input.automatic != null ? `Trigger: ${input.automatic ? "Stripe automatic payout schedule" : "manual payout"}` : null,
      input.failureMessage ? `Failure reason: ${input.failureMessage}` : null,
      "",
      isFailed
        ? "If automatic payouts are still enabled, consider switching to manual payouts (Dashboard → Settings → Balance) so platform money stays available for driver transfers."
        : "This balance is no longer available for driver transfers or refunds — keep it in mind when reviewing sweep failures.",
    ]
      .filter(Boolean)
      .join("\n");

    for (const admin of admins) {
      await this.queueAndSend({
        actorUserId: admin.id,
        toUserId: admin.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_PLATFORM_PAYOUT,
        templateCode: "admin-platform-payout",
        toEmail: admin.email,
        subject,
        body,
        payload: {
          payoutId: input.payoutId,
          status: input.status,
          amount: input.amount,
          currency: input.currency,
          automatic: input.automatic ?? null,
          failureMessage: input.failureMessage ?? null,
        },
      });
    }
  }

  /**
   * Notify customer that their payment failed asynchronously.
   * Triggered by the `payment_intent.payment_failed` webhook — this fires
   * when Stripe rejects a charge after the initial creation (e.g., fraud
   * check fails, card reported stolen between auth and capture).
   *
   * Note: most failures happen synchronously during create-from-quote and
   * are surfaced via BadRequestException. This notification covers the rare
   * async failure case.
   */
  async notifyPaymentFailed(input: {
    deliveryId: string;
    amount: number;
    failureReason?: string;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: { select: { email: true, fullName: true } },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyPaymentFailed: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;
    if (!toEmail) return null;

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const reason = input.failureReason || "Your bank declined the charge.";

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_FAILED,
      templateCode: "payment-failed",
      toEmail,
      subject: `Payment failed — delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        `We were unable to charge your card for ${amountStr} for delivery #${deliveryRef}.`,
        "",
        `Reason: ${reason}`,
        "",
        "To reschedule this delivery, please update your payment method in the app and try again. If you believe this is an error, please contact your bank or our support team.",
        "",
        "---",
        "Delivery Details",
        `Delivery: #${deliveryRef}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Amount: ${amountStr}`,
        "---",
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        amount: input.amount,
        failureReason: reason,
      },
    });
  }

  /**
   * Notify the customer that a remainder charge is pending — they owe
   * money for a completed delivery because they removed their card
   * between trip start and trip completion.
   *
   * Called by handleCompletionTx in paymentPayout.engine.ts when the
   * remainder PaymentIntent fails to capture. The system will retry
   * the charge daily for 7 days. After 7 days, it's marked UNCOLLECTIBLE
   * and admin contacts the customer manually.
   *
   * The customer needs to know:
   *   1. They owe money for a completed delivery
   *   2. They should add a card so the system can retry the charge
   *   3. If they don't, the account will be flagged after 7 days
   */
  async notifyRemainderChargePending(input: {
    deliveryId: string;
    remainderAmount: number;
    dueAt: string; // ISO date — when the system will give up retrying
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            businessName: true,
            user: { select: { email: true, fullName: true } },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyRemainderChargePending: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;
    if (!toEmail) return null;

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      delivery.customer?.businessName ??
      "Customer";

    const amountStr = `$${Number(input.remainderAmount).toFixed(2)}`;
    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const dueAtStr = new Date(input.dueAt).toLocaleDateString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    return this.queueAndSend({
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_FAILED, // reuse — closest existing type
      templateCode: "remainder-charge-pending",
      toEmail,
      subject: `[ACTION REQUIRED] Outstanding balance — ${amountStr} for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        `Your delivery #${deliveryRef} has been completed, but we were unable to charge the remaining balance of ${amountStr} to your saved card.`,
        "",
        "What happened:",
        "• The lock-in fee at trip start was captured successfully.",
        "• Between trip start and trip completion, your saved card was removed from your account.",
        "• The remaining balance could not be charged at trip completion.",
        "",
        "What you need to do:",
        "1. Add a card under Payment Methods in your account.",
        "2. The system will automatically retry the charge within 24 hours of you adding a card.",
        "3. The charge must succeed by " + dueAtStr + ". After that, the balance will be marked uncollectible and you will need to contact support to arrange payment manually.",
        "",
        "If you have already added a new card, no further action is needed — the system will retry the charge automatically.",
        "",
        "---",
        "Delivery Details",
        `Delivery: #${deliveryRef}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Outstanding balance: ${amountStr}`,
        `Retry deadline: ${dueAtStr}`,
        "---",
        "",
        "If you have any questions, please contact support.",
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        remainderAmount: input.remainderAmount,
        dueAt: input.dueAt,
      },
    });
  }

  private async notifyStatusChangeInternal(input: {
    deliveryId: string;
    actorUserId?: string | null;
    type: EnumNotificationEventType;
    templateCode: string;
    subject: string;
    intro: string;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const toEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    if (!toEmail) {
      return null;
    }

    const displayName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      "Customer";

    return this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: input.type,
      templateCode: input.templateCode,
      toEmail,
      subject: input.subject,
      body: [
        `Hi ${displayName},`,
        "",
        input.intro,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
      },
    });
  }

  private formatWindow(
    start?: Date | string | null,
    end?: Date | string | null
  ): string {
    if (!start || !end) {
      return "Not set";
    }

    return `${new Date(start).toISOString()} → ${new Date(end).toISOString()}`;
  }

  private wrapSimpleHtml(
    subject: string,
    body: string,
    action?: { url: string; label?: string | null } | null
  ): string {
    const escapedSubject = this.escapeHtml(subject);
    const escapedBody = this.escapeHtml(body).replace(/\n/g, "<br />");

    // Convert URLs (especially tracking links) into clickable <a> tags
    // so they work reliably on mobile email clients. Trailing punctuation
    // stays OUT of the href/anchor: a sentence like
    // "...complete at: https://host/path?token=abc." must not mail a
    // corrupted token (token "abc." → "Invalid or expired token").
    const withLinks = escapedBody.replace(
      /https?:\/\/[^\s<]+/g,
      (match) => {
        const url = match.replace(/[.,!?:;')"\]]+$/, "");
        const trail = match.slice(url.length);
        return (
          `<a href="${url}" style="color: #2563eb; word-break: break-all;">${url}</a>` +
          trail
        );
      }
    );

    // Primary CTA when the sender supplied one: a real button (same style
    // as the tracking "Track Delivery" button) + a clickable copy-fallback
    // link, so the message reads "click the button, or copy this link".
    const actionHtml = action
      ? `
      <div style="margin: 24px 0;">
        <a href="${this.escapeHtml(action.url)}" style="display: inline-block; padding: 12px 24px; background-color: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 16px;">${this.escapeHtml(action.label ?? "Open")}</a>
      </div>
      <p style="font-size: 13px; color: #555;">Or copy this link: <a href="${this.escapeHtml(action.url)}" style="color: #2563eb; word-break: break-all;">${this.escapeHtml(action.url)}</a></p>`
      : "";

    return `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111; max-width: 600px; margin: 0 auto;">
        <h2>${escapedSubject}</h2>
        <p>${withLinks}</p>${actionHtml}
      </div>
    `;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
  async notifyDeliveryCancelled(input: {
    deliveryId: string;
    actorUserId?: string | null;
    driverId?: string | null;
    /** True when the trip was started (lock-in captured) before cancel. */
    lockInRetained?: boolean;
    /** The lock-in base fee amount charged (in dollars), if retained. */
    lockInAmount?: number | null;
    /** Driver's share % at the time of lock-in. */
    lockInDriverSharePct?: number | null;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        pickupAddress: true,
        dropoffAddress: true,
        customer: {
          select: {
            id: true,
            contactEmail: true,
            contactName: true,
            user: {
              select: {
                email: true,
                fullName: true,
              },
            },
          },
        },
        assignments: {
          where: {
            ...(input.driverId ? { driverId: input.driverId } : {}),
          },
          orderBy: { assignedAt: "desc" },
          take: 1,
          select: {
            driver: {
              select: {
                id: true,
                phone: true,
                user: {
                  select: {
                    email: true,
                    fullName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!delivery) {
      throw new Error("Delivery not found");
    }

    const lockInRetained = !!input.lockInRetained && !!input.lockInAmount && input.lockInAmount > 0;
    const lockInAmount = Number(input.lockInAmount ?? 0);
    const driverSharePct = Number(input.lockInDriverSharePct ?? 60);
    const driverNet = Number((lockInAmount * driverSharePct / 100).toFixed(2));

    const customerEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      null;

    const customerName =
      delivery.customer?.user?.fullName ??
      delivery.customer?.contactName ??
      "Customer";

    if (customerEmail) {
      const bodyLines = [
        `Hi ${customerName},`,
        "",
        "Your delivery has been cancelled.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ];

      if (lockInRetained) {
        bodyLines.push(
          "",
          "Important — base fee charged",
          `Because the driver had already started this trip, the non-refundable base fee of $${lockInAmount.toFixed(2)} has been charged to your card. This charge is final and will not be refunded. The driver is compensated for arriving and starting the trip.`,
          "If you believe this is in error, please contact our operations team.",
        );
      }

      await this.queueAndSend({
        actorUserId: input.actorUserId ?? null,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        driverId: input.driverId ?? null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.DELIVERY_CANCELLED,
        templateCode: lockInRetained
          ? "delivery-cancelled-lock-in-customer"
          : "delivery-cancelled-customer",
        toEmail: customerEmail,
        subject: lockInRetained
          ? `Your delivery has been cancelled — base fee of $${lockInAmount.toFixed(2)} charged`
          : "Your delivery has been cancelled",
        body: bodyLines.join("\n"),
        payload: {
          deliveryId: delivery.id,
          status: delivery.status,
          lockInRetained,
          lockInAmount: lockInRetained ? lockInAmount : null,
        },
      });
    }

    const assignedDriver = delivery.assignments?.[0]?.driver;
    const driverEmail = assignedDriver?.user?.email ?? null;
    const driverName = assignedDriver?.user?.fullName ?? "Driver";

    if (driverEmail) {
      const bodyLines = [
        `Hi ${driverName},`,
        "",
        "The job you booked has been cancelled.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ];

      if (lockInRetained) {
        bodyLines.push(
          "",
          "Good news — your lock-in payout is secured",
          `Because you had already started this trip, the base fee of $${lockInAmount.toFixed(2)} was captured from the customer. Your share (${driverSharePct}% = $${driverNet.toFixed(2)}) is locked in and will be included in your next payout.`,
          "No further action is needed from you for this delivery.",
        );
      }

      await this.queueAndSend({
        actorUserId: input.actorUserId ?? null,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        driverId: assignedDriver?.id ?? input.driverId ?? null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.DELIVERY_CANCELLED,
        templateCode: lockInRetained
          ? "delivery-cancelled-lock-in-driver"
          : "delivery-cancelled-driver",
        toEmail: driverEmail,
        subject: lockInRetained
          ? `Delivery cancelled — your $${driverNet.toFixed(2)} lock-in payout is secured`
          : "A booked delivery was cancelled",
        body: bodyLines.join("\n"),
        payload: {
          deliveryId: delivery.id,
          status: delivery.status,
          lockInRetained,
          lockInAmount: lockInRetained ? lockInAmount : null,
          driverNet: lockInRetained ? driverNet : null,
        },
      });
    }

    return true;
  }

  async notifyDeliveryAssigned(input: {
  deliveryId: string;
  driverId: string;
  actorUserId?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: {
          driverId: input.driverId,
          unassignedAt: null,
        },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              phone: true,
              user: {
                select: {
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const assignedDriver = delivery.assignments?.[0]?.driver ?? null;
  const driverEmail = assignedDriver?.user?.email ?? null;
  const driverName = assignedDriver?.user?.fullName ?? "Driver";

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.driverId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_ASSIGNED,
      templateCode: "delivery-assigned-customer",
      toEmail: customerEmail,
      subject: "Your delivery has been assigned",
      body: [
        `Hi ${customerName},`,
        "",
        "A driver has been assigned to your delivery.",
        `Driver: ${driverName}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        driverId: input.driverId,
        status: delivery.status,
      },
    });
  }

  if (driverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.driverId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_ASSIGNED,
      templateCode: "delivery-assigned-driver",
      toEmail: driverEmail,
      subject: "You have been assigned a delivery",
      body: [
        `Hi ${driverName},`,
        "",
        "You have been assigned to a delivery.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        driverId: input.driverId,
        status: delivery.status,
      },
    });
  }

  return true;
}

async notifyDeliveryReassigned(input: {
  deliveryId: string;
  newDriverId: string;
  previousDriverId?: string | null;
  actorUserId?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        orderBy: { assignedAt: "desc" },
        take: 5,
        select: {
          driverId: true,
          unassignedAt: true,
          driver: {
            select: {
              id: true,
              phone: true,
              user: {
                select: {
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  const newAssignment =
    delivery.assignments?.find(
      (a) => a.driverId === input.newDriverId && !a.unassignedAt
    ) ?? null;

  const previousAssignment =
    input.previousDriverId
      ? delivery.assignments?.find((a) => a.driverId === input.previousDriverId) ?? null
      : null;

  const newDriver = newAssignment?.driver ?? null;
  const previousDriver = previousAssignment?.driver ?? null;

  const newDriverEmail = newDriver?.user?.email ?? null;
  const newDriverName = newDriver?.user?.fullName ?? "Driver";

  const previousDriverEmail = previousDriver?.user?.email ?? null;
  const previousDriverName = previousDriver?.user?.fullName ?? "Driver";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.newDriverId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_REASSIGNED,
      templateCode: "delivery-reassigned-customer",
      toEmail: customerEmail,
      subject: "Your delivery driver has been updated",
      body: [
        `Hi ${customerName},`,
        "",
        "Your delivery has been reassigned to a new driver.",
        `New driver: ${newDriverName}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        newDriverId: input.newDriverId,
        previousDriverId: input.previousDriverId ?? null,
        status: delivery.status,
      },
    });
  }

  if (newDriverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.newDriverId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_REASSIGNED,
      templateCode: "delivery-reassigned-new-driver",
      toEmail: newDriverEmail,
      subject: "You have been assigned a delivery",
      body: [
        `Hi ${newDriverName},`,
        "",
        "You have been assigned to a delivery.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        newDriverId: input.newDriverId,
        previousDriverId: input.previousDriverId ?? null,
        status: delivery.status,
      },
    });
  }

  if (previousDriverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.previousDriverId ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_REASSIGNED,
      templateCode: "delivery-reassigned-previous-driver",
      toEmail: previousDriverEmail,
      subject: "You have been unassigned from a delivery",
      body: [
        `Hi ${previousDriverName},`,
        "",
        "You have been unassigned from a delivery.",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        newDriverId: input.newDriverId,
        previousDriverId: input.previousDriverId ?? null,
        status: delivery.status,
      },
    });
  }

  return true;
}

async notifyDeliveryForceCancelled(input: {
  deliveryId: string;
  actorUserId?: string | null;
  driverId?: string | null;
  reason?: string | null;
  /** True when the trip was started (lock-in captured) before force-cancel. */
  lockInRetained?: boolean;
  /** The lock-in base fee amount charged (in dollars), if retained. */
  lockInAmount?: number | null;
  /** Driver's share % at the time of lock-in. */
  lockInDriverSharePct?: number | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: {
          ...(input.driverId ? { driverId: input.driverId } : {}),
        },
        orderBy: { assignedAt: "desc" },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const lockInRetained = !!input.lockInRetained && !!input.lockInAmount && input.lockInAmount > 0;
  const lockInAmount = Number(input.lockInAmount ?? 0);
  const driverSharePct = Number(input.lockInDriverSharePct ?? 60);
  const driverNet = Number((lockInAmount * driverSharePct / 100).toFixed(2));

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    const bodyLines = [
      `Hi ${customerName},`,
      "",
      "Your delivery has been cancelled by Operations/Admin.",
      input.reason ? `Reason: ${input.reason}` : "",
      `Pickup: ${delivery.pickupAddress}`,
      `Drop-off: ${delivery.dropoffAddress}`,
      `Status: ${delivery.status}`,
    ].filter(Boolean);

    if (lockInRetained) {
      bodyLines.push(
        "",
        "Important — base fee charged",
        `Because the driver had already started this trip, the non-refundable base fee of $${lockInAmount.toFixed(2)} has been charged to your card. This charge is final and will not be refunded, even though the delivery was cancelled by our team.`,
        "If you have questions about this charge, please reply to this email or contact our operations team.",
      );
    }

    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: input.driverId ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_CANCELLED,
      templateCode: lockInRetained
        ? "delivery-force-cancelled-lock-in-customer"
        : "delivery-force-cancelled-customer",
      toEmail: customerEmail,
      subject: lockInRetained
        ? `Your delivery has been cancelled — base fee of $${lockInAmount.toFixed(2)} charged`
        : "Your delivery has been cancelled",
      body: bodyLines.join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        reason: input.reason ?? null,
        lockInRetained,
        lockInAmount: lockInRetained ? lockInAmount : null,
      },
    });
  }

  const assignedDriver = delivery.assignments?.[0]?.driver ?? null;
  const driverEmail = assignedDriver?.user?.email ?? null;
  const driverName = assignedDriver?.user?.fullName ?? "Driver";

  if (driverEmail) {
    const bodyLines = [
      `Hi ${driverName},`,
      "",
      "A delivery assigned to you has been cancelled by Operations/Admin.",
      input.reason ? `Reason: ${input.reason}` : "",
      `Pickup: ${delivery.pickupAddress}`,
      `Drop-off: ${delivery.dropoffAddress}`,
      `Status: ${delivery.status}`,
    ].filter(Boolean);

    if (lockInRetained) {
      bodyLines.push(
        "",
        "Good news — your lock-in payout is secured",
        `Because you had already started this trip, the base fee of $${lockInAmount.toFixed(2)} was captured from the customer. Your share (${driverSharePct}% = $${driverNet.toFixed(2)}) is locked in and will be included in your next payout, regardless of the admin cancellation.`,
        "No further action is needed from you for this delivery.",
      );
    }

    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: assignedDriver?.id ?? input.driverId ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_CANCELLED,
      templateCode: lockInRetained
        ? "delivery-force-cancelled-lock-in-driver"
        : "delivery-force-cancelled-driver",
      toEmail: driverEmail,
      subject: lockInRetained
        ? `Delivery cancelled by admin — your $${driverNet.toFixed(2)} lock-in payout is secured`
        : "A delivery was cancelled by admin",
      body: bodyLines.join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        reason: input.reason ?? null,
        lockInRetained,
        lockInAmount: lockInRetained ? lockInAmount : null,
        driverNet: lockInRetained ? driverNet : null,
      },
    });
  }

  return true;
}

async notifyDisputeOpened(input: {
  deliveryId: string;
  actorUserId?: string | null;
  reason: string;
  legalHold?: boolean;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: { unassignedAt: null },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_OPENED,
      templateCode: "dispute-opened-customer",
      toEmail: customerEmail,
      subject: "A dispute has been opened for your delivery",
      body: [
        `Hi ${customerName},`,
        "",
        "A dispute has been opened for your delivery.",
        `Reason: ${input.reason}`,
        input.legalHold === true ? "Legal hold: ON" : "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        reason: input.reason,
        legalHold: input.legalHold === true,
      },
    });
  }

  const assignedDriver = delivery.assignments?.[0]?.driver ?? null;
  const driverEmail = assignedDriver?.user?.email ?? null;
  const driverName = assignedDriver?.user?.fullName ?? "Driver";

  if (driverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: assignedDriver?.id ?? null,
      // Explicit: the driver-worded dispute email must ring the DRIVER's
      // bell. Without it, a missing driverId would silently fall back to
      // the customer via the template-code heuristic.
      toUserId: assignedDriver?.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_OPENED,
      templateCode: "dispute-opened-driver",
      toEmail: driverEmail,
      subject: "A dispute has been opened for a delivery you completed",
      body: [
        `Hi ${driverName},`,
        "",
        "A dispute has been opened for a delivery you completed. This means the customer has asked their bank to reverse the charge.",
        "",
        `Reason: ${input.reason}`,
        input.legalHold === true ? "Legal hold: ON (your payout for this delivery is held until the dispute is resolved)" : "",
        "",
        "What this means for your payout:",
        "• If you have already been paid for this delivery, a proportional clawback adjustment will be applied to your NEXT payout.",
        "• If your payout is still pending, it will be held until the dispute is resolved.",
        "• If the dispute is resolved in our favor (we win), the clawback will be reversed — you get your full payout back.",
        "• If the dispute is resolved in the customer's favor (we lose), the clawback stays — you keep the money you already received, but you don't get an additional payout for this delivery.",
        "",
        "You don't need to do anything — we will handle the dispute response with the customer's bank. You will receive another email when the dispute is resolved.",
        "",
        "---",
        "Delivery Details",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        reason: input.reason,
        legalHold: input.legalHold === true,
      },
    });
  }

  return true;
}

async notifyLegalHoldUpdated(input: {
  deliveryId: string;
  actorUserId?: string | null;
  legalHold: boolean;
  note?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (!customerEmail) {
    return null;
  }

  await this.queueAndSend({
    actorUserId: input.actorUserId ?? null,
    customerId: delivery.customerId,
    deliveryId: delivery.id,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.DISPUTE_UPDATED,
    templateCode: input.legalHold
      ? "legal-hold-enabled"
      : "legal-hold-disabled",
    toEmail: customerEmail,
    subject: input.legalHold
      ? "Legal hold has been placed on your delivery dispute"
      : "Legal hold has been removed from your delivery dispute",
    body: [
      `Hi ${customerName},`,
      "",
      input.legalHold
        ? "A legal hold has been placed on your delivery dispute."
        : "The legal hold on your delivery dispute has been removed.",
      input.note ? `Note: ${input.note}` : "",
      `Pickup: ${delivery.pickupAddress}`,
      `Drop-off: ${delivery.dropoffAddress}`,
      `Status: ${delivery.status}`,
    ]
      .filter(Boolean)
      .join("\n"),
    payload: {
      deliveryId: delivery.id,
      status: delivery.status,
      legalHold: input.legalHold,
      note: input.note ?? null,
    },
  });

  return true;
}

/**
 * Notify customer (and assigned driver, if any) that a dispute was
 * RESOLVED. Sends different copy depending on whether a refund was
 * issued (customer-favor) or not (driver-favor / no refund).
 *
 * Mirrors the notifyDisputeOpened pattern: load delivery + customer +
 * assigned driver, build email bodies, queueAndSend to each recipient.
 */
async notifyDisputeResolved(input: {
  deliveryId: string;
  actorUserId?: string | null;
  resolutionNote?: string | null;
  refundIssued: boolean;
  refundAmount?: number | null;
  stripeRefundId?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
      assignments: {
        where: { unassignedAt: null },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  fullName: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;
  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    const refundLine = input.refundIssued
      ? input.refundAmount != null
        ? `A refund of $${Number(input.refundAmount).toFixed(2)} has been issued to your original payment method. Please allow 5-10 business days for it to appear.`
        : "A full refund has been issued to your original payment method. Please allow 5-10 business days for it to appear."
      : "No refund will be issued for this dispute.";

    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_UPDATED,
      templateCode: "dispute-resolved-customer",
      toEmail: customerEmail,
      subject: "Your delivery dispute has been resolved",
      body: [
        `Hi ${customerName},`,
        "",
        "Your delivery dispute has been resolved.",
        refundLine,
        input.resolutionNote ? `Note from our team: ${input.resolutionNote}` : "",
        "",
        "---",
        "Delivery Details",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        refundIssued: input.refundIssued,
        refundAmount: input.refundAmount ?? null,
        stripeRefundId: input.stripeRefundId ?? null,
        resolutionNote: input.resolutionNote ?? null,
      },
    });
  }

  const assignedDriver = delivery.assignments?.[0]?.driver ?? null;
  const driverEmail = assignedDriver?.user?.email ?? null;
  const driverName = assignedDriver?.user?.fullName ?? "Driver";

  if (driverEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      driverId: assignedDriver?.id ?? null,
      // Explicit: driver-worded resolution email → driver's bell (see
      // dispute-opened-driver note).
      toUserId: assignedDriver?.user?.id ?? null,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_UPDATED,
      templateCode: "dispute-resolved-driver",
      toEmail: driverEmail,
      subject: "A dispute on a delivery you completed has been resolved",
      body: [
        `Hi ${driverName},`,
        "",
        "A dispute on a delivery you completed has been resolved.",
        input.refundIssued
          ? "The dispute was resolved in the customer's favor — a refund has been issued. A proportional clawback adjustment will be applied to your next payout."
          : "The dispute was resolved in our favor — no refund was issued. Your payout for this delivery will be released (or the held clawback will be reversed).",
        input.resolutionNote ? `Note: ${input.resolutionNote}` : "",
        "",
        "---",
        "Delivery Details",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        refundIssued: input.refundIssued,
        refundAmount: input.refundAmount ?? null,
        resolutionNote: input.resolutionNote ?? null,
      },
    });
  }

  return true;
}

/**
 * Notify customer that a dispute was REJECTED (admin decided it had no merit).
 * rejectionReason is required and is shared with the customer.
 */
async notifyDisputeRejected(input: {
  deliveryId: string;
  actorUserId?: string | null;
  rejectionReason: string;
  note?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;
  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_UPDATED,
      templateCode: "dispute-rejected-customer",
      toEmail: customerEmail,
      subject: "Update on your delivery dispute",
      body: [
        `Hi ${customerName},`,
        "",
        "After reviewing your delivery dispute, we have determined that it does not warrant a refund.",
        "",
        `Reason: ${input.rejectionReason}`,
        input.note ? `Additional note: ${input.note}` : "",
        "",
        "If you have additional information to share, you can reply to this email.",
        "",
        "---",
        "Delivery Details",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        rejectionReason: input.rejectionReason,
        note: input.note ?? null,
      },
    });
  }

  return true;
}

/**
 * Notify customer that a dispute was CLOSED (administratively closed
 * after being resolved or rejected). Lighter-weight than the
 * resolve/reject notifications — just confirms the dispute is now
 * formally closed.
 */
async notifyDisputeClosed(input: {
  deliveryId: string;
  actorUserId?: string | null;
  closingNote?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;
  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  if (customerEmail) {
    await this.queueAndSend({
      actorUserId: input.actorUserId ?? null,
      customerId: delivery.customerId,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DISPUTE_UPDATED,
      templateCode: "dispute-closed-customer",
      toEmail: customerEmail,
      subject: "Your delivery dispute has been closed",
      body: [
        `Hi ${customerName},`,
        "",
        "Your delivery dispute has been formally closed. No further action is required from you.",
        input.closingNote ? `Note: ${input.closingNote}` : "",
        "",
        "---",
        "Delivery Details",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Status: ${delivery.status}`,
        "---",
      ]
        .filter(Boolean)
        .join("\n"),
      payload: {
        deliveryId: delivery.id,
        status: delivery.status,
        closingNote: input.closingNote ?? null,
      },
    });
  }

  return true;
}

/**
 * Notify relevant parties that a note was added to a dispute.
 * Customer-facing only — internal admin notes shouldn't always go to
 * the customer, so this is currently a no-op for the customer unless
 * we later add a "shareWithCustomer" flag.
 *
 * For now this method exists as a placeholder so the engine has a
 * consistent call site — it can be wired up later when product
 * decides the rules for customer-visible notes.
 */
async notifyDisputeNoteAdded(_input: {
  deliveryId: string;
  actorUserId?: string | null;
  note: string;
}) {
  // Intentional no-op for now — see method doc.
  return true;
}

async notifyComplianceApproved(input: {
  deliveryId: string;
  actorUserId?: string | null;
  note?: string | null;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      compliance: {
        select: {
          id: true,
          vinConfirmed: true,
          verifiedByUserId: true,
          verifiedByAdminAt: true,
        },
      },
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          businessName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    throw new Error("Delivery not found");
  }

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  if (!customerEmail) {
    return null;
  }

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    delivery.customer?.businessName ??
    "Customer";

  await this.queueAndSend({
    actorUserId: input.actorUserId ?? null,
    customerId: delivery.customerId,
    deliveryId: delivery.id,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.DELIVERY_STATUS_CHANGED,
    templateCode: "compliance-approved",
    toEmail: customerEmail,
    subject: "Delivery compliance has been approved",
    body: [
      `Hi ${customerName},`,
      "",
      "Your delivery compliance has been reviewed and approved by Operations/Admin.",
      input.note ? `Note: ${input.note}` : "",
      `Pickup: ${delivery.pickupAddress}`,
      `Drop-off: ${delivery.dropoffAddress}`,
      `Status: ${delivery.status}`,
      delivery.compliance?.verifiedByAdminAt
        ? `Approved at: ${delivery.compliance.verifiedByAdminAt.toISOString()}`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
    payload: {
      deliveryId: delivery.id,
      status: delivery.status,
      complianceId: delivery.compliance?.id ?? null,
      verifiedByUserId: delivery.compliance?.verifiedByUserId ?? null,
      verifiedByAdminAt: delivery.compliance?.verifiedByAdminAt ?? null,
      note: input.note ?? null,
    },
  });

  return true;
}
async notifyDealerApproved(input: {
  customerId: string;
  actorUserId?: string | null;
}) {
  const customer = await this.prisma.customer.findUnique({
    where: { id: input.customerId },
    select: {
      id: true,
      approvalStatus: true,
      businessName: true,
      contactName: true,
      contactEmail: true,
      approvedAt: true,
      user: {
        select: {
          email: true,
          fullName: true,
        },
      },
    },
  });

  if (!customer) {
    throw new Error("Customer not found");
  }

  const toEmail =
    customer.user?.email ??
    customer.contactEmail ??
    null;

  if (!toEmail) {
    return null;
  }

  const displayName =
    customer.businessName ??
    customer.user?.fullName ??
    customer.contactName ??
    "Customer";

  return this.queueAndSend({
    actorUserId: input.actorUserId ?? null,
    customerId: customer.id,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.DEALER_APPROVED,
    templateCode: "dealer-approved",
    toEmail,
    subject: "Your dealer account has been approved",
    body: [
      `Hi ${displayName},`,
      "",
      "Your business/dealer account has been approved.",
      "You can now sign in and create delivery requests.",
      customer.approvedAt
        ? `Approved at: ${customer.approvedAt.toISOString()}`
        : "",
      `Approval status: ${customer.approvalStatus}`,
    ]
      .filter(Boolean)
      .join("\n"),
    payload: {
      customerId: customer.id,
      approvalStatus: customer.approvalStatus,
      approvedAt: customer.approvedAt ?? null,
    },
  });
}

async notifyDriverApproved(input: {
  driverId: string;
  actorUserId?: string | null;
}) {
  const driver = await this.prisma.driver.findUnique({
    where: { id: input.driverId },
    select: {
      id: true,
      status: true,
      approvedAt: true,
      user: {
        select: {
          email: true,
          fullName: true,
        },
      },
    },
  });

  if (!driver) {
    throw new Error("Driver not found");
  }

  const toEmail = driver.user?.email ?? null;

  if (!toEmail) {
    return null;
  }

  const displayName = driver.user?.fullName ?? "Driver";

  return this.queueAndSend({
    actorUserId: input.actorUserId ?? null,
    driverId: driver.id,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.DRIVER_APPROVED,
    templateCode: "driver-approved",
    toEmail,
    subject: "Your driver account has been approved",
    body: [
      `Hi ${displayName},`,
      "",
      "Your driver account has been approved.",
      "You can now sign in and start receiving delivery opportunities.",
      driver.approvedAt ? `Approved at: ${driver.approvedAt.toISOString()}` : "",
      `Status: ${driver.status}`,
    ]
      .filter(Boolean)
      .join("\n"),
    payload: {
      driverId: driver.id,
      status: driver.status,
      approvedAt: driver.approvedAt ?? null,
    },
  });
}
async notifyTrackingAvailableAfterBooking(input: {
  deliveryId: string;
  trackingUrl: string;
}) {
  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      customerId: true,
      pickupAddress: true,
      dropoffAddress: true,
      recipientEmail: true,
      recipientName: true,
      customer: {
        select: {
          id: true,
          contactEmail: true,
          contactName: true,
          user: {
            select: {
              email: true,
              fullName: true,
            },
          },
        },
      },
    },
  });

  if (!delivery) throw new Error("Delivery not found");

  const customerEmail =
    delivery.customer?.user?.email ??
    delivery.customer?.contactEmail ??
    null;

  const customerName =
    delivery.customer?.user?.fullName ??
    delivery.customer?.contactName ??
    "Customer";

  // CUSTOMER EMAIL
  if (customerEmail) {
    await this.queueAndSend({
      deliveryId: delivery.id,
      customerId: delivery.customerId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_BOOKED,
      templateCode: "tracking-available-customer",
      toEmail: customerEmail,
      subject: "Tracking available for your delivery",
      body: [
        `Hi ${customerName},`,
        "",
        "A driver has been assigned to your delivery.",
        "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        "",
        `Tracking link: ${input.trackingUrl}`,
      ].join("\n"),
    });
  }

  // RECIPIENT EMAIL
  if (delivery.recipientEmail) {
    await this.queueAndSend({
      deliveryId: delivery.id,
      customerId: delivery.customerId,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DELIVERY_BOOKED,
      templateCode: "tracking-available-recipient",
      toEmail: delivery.recipientEmail,
      subject: "Track your vehicle delivery",
      body: [
        `Hi ${delivery.recipientName ?? "Recipient"},`,
        "",
        "Your vehicle delivery is scheduled.",
        "",
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        "",
        `Tracking link: ${input.trackingUrl}`,
      ].join("\n"),
    });
  }

  return true;
}

/**
 * Admin-facing self-notification when a lock-in trip is cancelled.
 *
 * This gives the admin who cancelled immediate in-app feedback that:
 *   - The lock-in fee was retained ($X)
 *   - The driver's share was secured ($Y = Z% of $X)
 *   - Both customer and driver were notified via email
 *
 * Without this, the admin only sees customer/driver-facing email subjects
 * in their bell (e.g. "Your delivery has been cancelled — base fee charged")
 * which is confusing because they didn't cancel THEIR OWN delivery.
 *
 * Created with actorUserId = admin's id and toEmail = admin's email, so
 * it shows up in the admin's bell only (not the customer's or driver's).
 */
async notifyAdminLockInRetainedOnCancel(input: {
  deliveryId: string;
  actorUserId: string;
  /** "admin-cancel" for Path B, "admin-force-cancel" for Path C */
  trigger: "admin-cancel" | "admin-force-cancel";
  /** Reason the admin provided (optional for Path B, required for Path C). */
  reason?: string | null;
  driverId?: string | null;
  lockInRetained: boolean;
  lockInAmount: number;
  lockInDriverSharePct?: number | null;
}) {
  // Look up the admin's email so we can address the notification to them.
  const admin = await this.prisma.user.findUnique({
    where: { id: input.actorUserId },
    select: {
      id: true,
      email: true,
      fullName: true,
      username: true,
    },
  });

  if (!admin?.email) {
    this.logger.debug(
      `notifyAdminLockInRetainedOnCancel: admin ${input.actorUserId} has no email, skipping`
    );
    return false;
  }

  const delivery = await this.prisma.deliveryRequest.findUnique({
    where: { id: input.deliveryId },
    select: {
      id: true,
      status: true,
      pickupAddress: true,
      dropoffAddress: true,
      customerId: true,
      customer: {
        select: {
          id: true,
          businessName: true,
          contactName: true,
        },
      },
      assignments: {
        where: input.driverId ? { driverId: input.driverId } : {},
        orderBy: { assignedAt: "desc" },
        take: 1,
        select: {
          driver: {
            select: {
              id: true,
              user: { select: { fullName: true } },
            },
          },
        },
      },
    },
  });

  if (!delivery) {
    this.logger.debug(
      `notifyAdminLockInRetainedOnCancel: delivery ${input.deliveryId} not found, skipping`
    );
    return false;
  }

  const customerLabel =
    delivery.customer?.businessName ??
    delivery.customer?.contactName ??
    "Customer";

  const driverLabel =
    delivery.assignments?.[0]?.driver?.user?.fullName ?? "Driver";

  const lockInAmount = Number(input.lockInAmount ?? 0);
  const driverSharePct = Number(input.lockInDriverSharePct ?? 60);
  const driverNet = Number((lockInAmount * driverSharePct / 100).toFixed(2));

  const actionLabel =
    input.trigger === "admin-force-cancel"
      ? "force-cancelled"
      : "cancelled";

  const subject = input.lockInRetained
    ? `Lock-in retained: delivery ${actionLabel} — $${lockInAmount.toFixed(2)} charged, customer + driver notified`
    : `Delivery ${actionLabel} — no lock-in fee (trip had not started)`;

  const bodyLines = [
    `Hi ${admin.fullName || admin.username || "admin"},`,
    "",
    `You ${actionLabel} delivery ${delivery.id}.`,
    `Pickup: ${delivery.pickupAddress}`,
    `Drop-off: ${delivery.dropoffAddress}`,
    `Customer: ${customerLabel}`,
    `Driver: ${driverLabel}`,
    input.reason ? `Reason: ${input.reason}` : null,
    "",
    input.lockInRetained
      ? "Lock-in outcome"
      : "Payment outcome",
    input.lockInRetained
      ? `Because the driver had already started this trip, the non-refundable base fee of $${lockInAmount.toFixed(2)} was charged to the customer. The driver's share (${driverSharePct}% = $${driverNet.toFixed(2)}) is secured and will be paid in their next payout.`
      : "The trip had not started yet, so no lock-in fee was charged. Any prior authorization hold will be released within 1-2 business days.",
    "",
    "Notifications sent",
    input.lockInRetained
      ? "Customer and driver were both emailed with the lock-in details. Both notifications also appear in their in-app bell."
      : "Customer and driver were both emailed about the cancellation. Both notifications also appear in their in-app bell.",
    "An AdminAuditLog row was written for this action — view it in the Audit Logs page.",
  ].filter((line): line is string => line !== null);

  await this.queueAndSend({
    actorUserId: input.actorUserId,
    customerId: delivery.customerId,
    deliveryId: delivery.id,
    driverId: input.driverId ?? null,
    channel: EnumNotificationEventChannel.EMAIL,
    type: EnumNotificationEventType.DELIVERY_CANCELLED,
    templateCode: input.lockInRetained
      ? "admin-lock-in-retained-confirmation"
      : "admin-cancel-confirmation",
    toEmail: admin.email,
    subject,
    body: bodyLines.join("\n"),
    payload: {
      deliveryId: delivery.id,
      status: delivery.status,
      trigger: input.trigger,
      reason: input.reason ?? null,
      lockInRetained: input.lockInRetained,
      lockInAmount: input.lockInRetained ? lockInAmount : null,
      driverNet: input.lockInRetained ? driverNet : null,
      customerNotified: true,
      driverNotified: true,
    },
  });

  return true;
}

  // ─────────────────────────────────────────────────────────────────
  // Driver payout INITIATED notification.
  //
  // Fires the moment the Stripe transfer API call returns successfully
  // (inside PaymentPayoutEngine.initiateDriverTransfer), NOT waiting for
  // the transfer.paid webhook. Reason: standard Stripe Connect transfers
  // take 1-2 business days to settle into the driver's Connect balance,
  // and the driver wants immediate confirmation that their trip payout
  // is on the way. The transfer.paid webhook still fires later and
  // triggers notifyDriverPayoutPaid for the "funds have landed" email.
  // ─────────────────────────────────────────────────────────────────
  async notifyDriverPayoutInitiated(input: {
    deliveryId: string;
    driverId: string;
    amount: number;
    transferId: string;
    payoutType?: "LOCK_IN_FEE" | "TRIP_COMPLETION";
  }) {
    const [delivery, driver] = await Promise.all([
      this.prisma.deliveryRequest.findUnique({
        where: { id: input.deliveryId },
        select: {
          id: true,
          pickupAddress: true,
          dropoffAddress: true,
        },
      }),
      this.prisma.driver.findUnique({
        where: { id: input.driverId },
        select: {
          id: true,
          user: { select: { email: true, fullName: true } },
        },
      }),
    ]);

    if (!delivery || !driver) {
      this.logger.warn(
        `notifyDriverPayoutInitiated: delivery ${input.deliveryId} or driver ${input.driverId} not found, skipping`,
      );
      return null;
    }

    const toEmail = driver.user?.email;
    if (!toEmail) {
      this.logger.warn(
        `notifyDriverPayoutInitiated: driver ${input.driverId} has no email, skipping`,
      );
      return null;
    }

    const displayName = driver.user?.fullName || "Driver";
    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const payoutLabel =
      input.payoutType === "LOCK_IN_FEE"
        ? "lock-in fee (trip started)"
        : "trip completion payout";

    // ── Special case: $0 payout (offset by adjustments) ──
    // When a driver has pending clawbacks (from refunds/disputes on
    // previous deliveries) that exceed the new payout amount, the
    // transfer is $0 — the clawbacks ate it. The driver needs a clear
    // explanation, not just "$0 payout initiated."
    const isOffsetByAdjustments =
      input.transferId === "OFFSET_BY_ADJUSTMENTS" ||
      (Number(input.amount) === 0 && input.payoutType !== "LOCK_IN_FEE");

    if (isOffsetByAdjustments) {
      return this.queueAndSend({
        driverId: driver.id,
        deliveryId: delivery.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.DRIVER_PAYOUT_INITIATED,
        templateCode: "driver-payout-offset",
        toEmail,
        subject: `Payout for delivery #${deliveryRef} — adjusted for previous refunds`,
        body: [
          `Hi ${displayName},`,
          "",
          `Your ${payoutLabel} for delivery #${deliveryRef} was offset by adjustments from previous refunds or disputes on your account.`,
          "",
          "What this means:",
          "• You had pending clawback adjustments from refunds or disputes on your previous deliveries.",
          "• These adjustments were deducted from this payout.",
          "• The full payout amount was applied to those adjustments, so no new funds are moving to your Connect balance for this delivery.",
          "",
          "If you believe this is incorrect, please contact support.",
          "",
          "---",
          "Payout Details",
          `Delivery: #${deliveryRef}`,
          `Pickup: ${delivery.pickupAddress}`,
          `Drop-off: ${delivery.dropoffAddress}`,
          `Gross amount: see your wallet for the breakdown`,
          `Adjustments applied: see your wallet for the breakdown`,
          `Net transfer: $0.00`,
          `Initiated at: ${new Date().toISOString()}`,
          "---",
          "",
          "Thank you for driving with 101 Drivers!",
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          driverId: driver.id,
          amount: input.amount,
          transferId: input.transferId,
          payoutType: input.payoutType ?? "TRIP_COMPLETION",
          offsetByAdjustments: true,
        },
      });
    }

    return this.queueAndSend({
      driverId: driver.id,
      deliveryId: delivery.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.DRIVER_PAYOUT_INITIATED,
      templateCode: "driver-payout-initiated",
      toEmail,
      subject: `Payout on its way — ${amountStr} for delivery #${deliveryRef}`,
      body: [
        `Hi ${displayName},`,
        "",
        `Your ${payoutLabel} of ${amountStr} for delivery #${deliveryRef} has been initiated.`,
        "",
        "The funds are now moving to your Stripe Connect account balance. You'll receive another email when the transfer settles (usually 1-2 business days for standard transfers, minutes for instant).",
        "",
        "Once the funds land in your Connect balance, you can pull them to your bank account from your driver wallet page.",
        "",
        "---",
        "Payout Details",
        `Delivery: #${deliveryRef}`,
        `Pickup: ${delivery.pickupAddress}`,
        `Drop-off: ${delivery.dropoffAddress}`,
        `Amount: ${amountStr}`,
        `Type: ${payoutLabel}`,
        `Stripe Transfer ID: ${input.transferId}`,
        `Initiated at: ${new Date().toISOString()}`,
        "---",
        "",
        "Thank you for driving with 101 Drivers!",
      ].join("\n"),
      payload: {
        deliveryId: delivery.id,
        driverId: driver.id,
        amount: input.amount,
        transferId: input.transferId,
        payoutType: input.payoutType ?? "TRIP_COMPLETION",
      },
    });
  }

  // ─────────────────────────────────────────────────────────────────
  // Admin commission received notification.
  //
  // Fires from the transfer.paid webhook handler (handleTransferPaid in
  // stripe-webhook.controller.ts). At that point:
  //   • The customer's full payment was captured (lock-in at trip start,
  //     remainder at completion).
  //   • The driver's transfer has settled into their Connect balance.
  //   • The platform's commission (gross - driverNet) is now realized
  //     in the platform's Stripe balance.
  //
  // This is the most Stripe-confirmed moment to notify the admin that
  // "your cut for this delivery is in the bank." Firing earlier (e.g.,
  // at transfer creation) would be premature — the transfer could still
  // fail and the commission would never materialize.
  // ─────────────────────────────────────────────────────────────────
  async notifyAdminCommissionReceived(input: {
    deliveryId: string;
    driverId: string;
    /** Gross amount captured from the customer (lock-in + remainder, or full). */
    grossAmount: number;
    /** Net amount transferred to the driver. */
    driverNetAmount: number;
    /** Platform commission = grossAmount - driverNetAmount. */
    commissionAmount: number;
    transferId: string;
  }) {
    const [delivery, driver] = await Promise.all([
      this.prisma.deliveryRequest.findUnique({
        where: { id: input.deliveryId },
        select: {
          id: true,
          pickupAddress: true,
          dropoffAddress: true,
          customerId: true,
          customer: {
            select: {
              id: true,
              businessName: true,
              contactName: true,
            },
          },
        },
      }),
      this.prisma.driver.findUnique({
        where: { id: input.driverId },
        select: {
          id: true,
          user: { select: { fullName: true } },
        },
      }),
    ]);

    if (!delivery) {
      this.logger.warn(
        `notifyAdminCommissionReceived: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    // Look up all admin users (role = ADMIN) and notify each one.
    // Most installations have a single admin, but the schema supports many
    // (e.g., finance team, ops lead) — better to over-notify than to miss
    // the person who needs to reconcile.
    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminCommissionReceived: no admin users found in DB, skipping (delivery ${input.deliveryId})`,
      );
      return null;
    }

    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const customerLabel =
      delivery.customer?.businessName ??
      delivery.customer?.contactName ??
      "Customer";
    const driverLabel = driver?.user?.fullName ?? "Driver";

    const grossStr = `$${Number(input.grossAmount).toFixed(2)}`;
    const driverStr = `$${Number(input.driverNetAmount).toFixed(2)}`;
    const commissionStr = `$${Number(input.commissionAmount).toFixed(2)}`;

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        driverId: input.driverId,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_COMMISSION_RECEIVED,
        templateCode: "admin-commission-received",
        toEmail: admin.email,
        subject: `Commission received — ${commissionStr} for delivery #${deliveryRef}`,
        body: [
          `Hi ${adminName},`,
          "",
          `Platform commission for delivery #${deliveryRef} has been received and is now in the platform Stripe balance.`,
          "",
          "The driver's transfer has settled (Stripe confirmed via the transfer.paid webhook), so all money movement for this delivery is now final.",
          "",
          "---",
          "Money Movement Summary",
          `Delivery: #${deliveryRef}`,
          `Customer: ${customerLabel}`,
          `Driver: ${driverLabel}`,
          `Pickup: ${delivery.pickupAddress}`,
          `Drop-off: ${delivery.dropoffAddress}`,
          "",
          `Customer paid (gross):     ${grossStr}`,
          `Driver payout (net):       ${driverStr}`,
          `Platform commission:       ${commissionStr}`,
          "",
          `Stripe Transfer ID: ${input.transferId}`,
          `Settled at: ${new Date().toISOString()}`,
          "---",
          "",
          "This is an automated notification triggered by the Stripe transfer.paid webhook. No manual action required.",
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          driverId: input.driverId,
          grossAmount: input.grossAmount,
          driverNetAmount: input.driverNetAmount,
          commissionAmount: input.commissionAmount,
          transferId: input.transferId,
        },
      }).catch((err: any) => {
        // One admin's notification failing should not block the others.
        this.logger.error(
          `Failed to send commission notification to admin ${admin.id} (${admin.email}): ${err.message}`,
        );
        return null;
      });
    });

    const results = await Promise.all(sendPromises);
    const sent = results.filter((r) => r !== null).length;
    this.logger.log(
      `notifyAdminCommissionReceived: sent to ${sent}/${admins.length} admin(s) for delivery ${input.deliveryId} (commission ${commissionStr})`,
    );
    return results[0];
  }

  // ─────────────────────────────────────────────────────────────────
  // Admin alert: COMPENSATION FAILED during a pricing edit.
  //
  // This is the worst-case scenario in the pricing edit flow:
  //   1. Dealer tried to edit pricing/addresses on a delivery
  //   2. We created a NEW Stripe PaymentIntent (auth hold on the customer's card)
  //   3. The DB transaction to record it failed
  //   4. We tried to CANCEL the new PI as compensation — and the cancel ALSO failed
  //
  // The customer now has a phantom authorization hold on their card with no
  // matching row in our DB. An admin MUST manually cancel the PI in the Stripe
  // dashboard to release the customer's funds.
  //
  // The notification body is a STEP-BY-STEP NARRATIVE so the admin can see
  // exactly what the dealer tried, what the system did at each step, where it
  // failed, and what they need to do. Mirrors the pattern of
  // notifyAdminCommissionReceived but with a much richer body.
  // ─────────────────────────────────────────────────────────────────
  async notifyAdminCompensationFailed(input: {
    deliveryId: string;
    /** The orphaned PaymentIntent id (starts with "pi_"). Admin needs this
     *  to look it up in the Stripe dashboard. */
    orphanedPaymentIntentId: string;
    /** The amount (in dollars) of the orphaned auth hold. */
    amount: number;
    /** The DB error that caused the original transaction to fail. */
    dbError?: string;
    /** The Stripe error that caused compensation to fail (cancel call). */
    stripeError?: string;
    /** What triggered the edit (audit trail). */
    reason?: string;
    /** Richer context for the step-by-step narrative. All optional so older
     *  callers (which only pass the basic fields) still work. */
    narrative?: PricingEditNarrativeContext;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        pickupAddress: true,
        dropoffAddress: true,
        customerId: true,
        status: true,
        customer: {
          select: {
            id: true,
            businessName: true,
            contactName: true,
            user: {
              select: { id: true, email: true, fullName: true, username: true },
            },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyAdminCompensationFailed: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminCompensationFailed: no admin users found in DB, skipping (delivery ${input.deliveryId}, orphaned PI ${input.orphanedPaymentIntentId})`,
      );
      return null;
    }

    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const customerLabel =
      delivery.customer?.businessName ??
      delivery.customer?.contactName ??
      "Customer";
    const amountStr = `$${Number(input.amount).toFixed(2)}`;
    const stripeDashboardUrl = `https://dashboard.stripe.com/payments/${input.orphanedPaymentIntentId}`;

    // Resolve the actor (dealer) name. Prefer the explicit narrative context
    // (which carries the user who pressed the button), fall back to the
    // customer's attached user.
    const actorUser = delivery.customer?.user;
    const actorName =
      input.narrative?.actorName ??
      actorUser?.fullName ??
      actorUser?.username ??
      actorUser?.email ??
      "Unknown dealer";
    const actorEmail =
      input.narrative?.actorEmail ?? actorUser?.email ?? "unknown";
    const actorRole = input.narrative?.actorRole ?? "DEALER";

    // Build the step-by-step narrative. This is the heart of what the user
    // asked for: "this dealer by name tries this and this and this step by
    // step then the system do this and then this fails this needs you".
    const narrativeLines = this.buildPricingEditNarrativeLines({
      deliveryId: delivery.id,
      deliveryRef,
      status: delivery.status,
      customerLabel,
      actorName,
      actorEmail,
      actorRole,
      actorUserId: input.narrative?.actorUserId ?? actorUser?.id ?? null,
      reason: input.reason,
      oldPrice: input.narrative?.oldPrice,
      newPrice: input.amount,
      oldQuoteId: input.narrative?.oldQuoteId,
      newQuoteId: input.narrative?.newQuoteId,
      oldPaymentIntentId: input.narrative?.oldPaymentIntentId,
      newPaymentIntentId: input.orphanedPaymentIntentId,
      oldPickupAddress: input.narrative?.oldPickupAddress,
      oldDropoffAddress: input.narrative?.oldDropoffAddress,
      newPickupAddress: input.narrative?.newPickupAddress ?? delivery.pickupAddress,
      newDropoffAddress: input.narrative?.newDropoffAddress ?? delivery.dropoffAddress,
      failureType: "COMPENSATION_FAILED",
      failureSteps: [
        {
          step: 1,
          label: "Loaded delivery and validated status",
          outcome: "ok" as const,
        },
        {
          step: 2,
          label: "Validated the new quote provided by the dealer",
          outcome: "ok" as const,
        },
        {
          step: 3,
          label: `Created a NEW Stripe PaymentIntent (${input.orphanedPaymentIntentId}) for ${amountStr} with manual capture`,
          outcome: "ok" as const,
        },
        {
          step: 4,
          label: "Ran the DB transaction to update the delivery + payment rows",
          outcome: "failed" as const,
          detail: input.dbError ?? "Unknown DB error",
        },
        {
          step: 5,
          label: `Compensation: tried to CANCEL the new PaymentIntent (${input.orphanedPaymentIntentId})`,
          outcome: "failed" as const,
          detail: input.stripeError ?? "Unknown Stripe error",
        },
      ],
      adminAction: [
        `1. Open the Stripe dashboard: ${stripeDashboardUrl}`,
        `2. Verify the PaymentIntent status (it should be "requires_capture").`,
        `3. Click "Cancel" to release the hold on the customer's card.`,
        `4. Reply to this email / mark resolved in the audit log once done.`,
      ],
      closing:
        "The original PaymentIntent for this delivery is still active and the delivery row is unchanged, so the customer is NOT double-charged. Only the orphaned hold above needs manual release.",
    });

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        driverId: null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.PAYMENT_FAILED,
        templateCode: "admin-compensation-failed",
        toEmail: admin.email,
        subject: `URGENT: Phantom auth hold ${amountStr} on delivery #${deliveryRef} — manual cancel required`,
        body: [`Hi ${adminName},`, "", ...narrativeLines].join("\n"),
        payload: {
          deliveryId: delivery.id,
          orphanedPaymentIntentId: input.orphanedPaymentIntentId,
          amount: input.amount,
          dbError: input.dbError ?? null,
          stripeError: input.stripeError ?? null,
          reason: input.reason ?? null,
          stripeDashboardUrl,
          severity: "critical",
          // Include the narrative so the admin notification bell dropdown
          // can render a structured preview if it wants to.
          narrative: (input.narrative ?? null) as any,
          actorName,
          actorEmail,
          actorRole,
          customerLabel,
          deliveryRef,
          // Structured step-by-step data for the admin NotificationBell to
          // render as a visual timeline (instead of just dumping the email
          // body text). The frontend PricingEditNarrativeCard component
          // consumes these arrays.
          failureSteps: [
            { step: 1, label: "Loaded delivery and validated status", outcome: "ok" as const },
            { step: 2, label: "Validated the new quote provided by the dealer", outcome: "ok" as const },
            {
              step: 3,
              label: `Created a NEW Stripe PaymentIntent (${input.orphanedPaymentIntentId}) for ${amountStr} with manual capture`,
              outcome: "ok" as const,
            },
            {
              step: 4,
              label: "Ran the DB transaction to update the delivery + payment rows",
              outcome: "failed" as const,
              detail: input.dbError ?? "Unknown DB error",
            },
            {
              step: 5,
              label: `Compensation: tried to CANCEL the new PaymentIntent (${input.orphanedPaymentIntentId})`,
              outcome: "failed" as const,
              detail: input.stripeError ?? "Unknown Stripe error",
            },
          ] as any,
          adminAction: [
            `Open the Stripe dashboard: ${stripeDashboardUrl}`,
            `Verify the PaymentIntent status (it should be "requires_capture").`,
            `Click "Cancel" to release the hold on the customer's card.`,
            `Reply to this email / mark resolved in the audit log once done.`,
          ] as any,
          failureType: "COMPENSATION_FAILED" as any,
          oldPaymentIntentId: input.narrative?.oldPaymentIntentId ?? null,
          newPaymentIntentId: input.orphanedPaymentIntentId,
          oldPrice: input.narrative?.oldPrice ?? null,
          newPrice: input.amount,
        },
      }).catch((err: any) => {
        this.logger.error(
          `Failed to send compensation-failed notification to admin ${admin.id} (${admin.email}): ${err.message}`,
        );
        return null;
      });
    });

    const results = await Promise.all(sendPromises);
    const sent = results.filter((r) => r !== null).length;
    this.logger.log(
      `notifyAdminCompensationFailed: sent to ${sent}/${admins.length} admin(s) for delivery ${input.deliveryId} (orphaned PI ${input.orphanedPaymentIntentId})`,
    );
    return results[0];
  }

  // ─────────────────────────────────────────────────────────────────
  // Admin alert: SYSTEM-LEVEL pricing edit failure (not compensation).
  //
  // Fires when the pricing edit engine fails for a reason that suggests a
  // SYSTEM problem rather than a user-card problem:
  //   - STRIPE_API_ERROR       (Stripe returned an unexpected error)
  //   - STRIPE_NOT_CONFIGURED  (server misconfiguration)
  //   - NEW_PI_FAILED_UNKNOWN  (PI came back in an unexpected status)
  //
  // These don't leave an orphan auth hold (the engine never persisted the
  // new PI), so no immediate manual action is required. But the admin should
  // still know because:
  //   - STRIPE_NOT_CONFIGURED means no dealer can edit pricing at all
  //   - STRIPE_API_ERROR could indicate a wider Stripe outage
  //   - NEW_PI_FAILED_UNKNOWN could indicate a Stripe API contract change
  //
  // Card-decline errors (NO_SAVED_CARD, CARD_DECLINED, CARD_REQUIRES_ACTION)
  // and INVALID_STATUS do NOT trigger this notification — those are user-side
  // issues the dealer can resolve themselves via the PricingEditErrorDialog.
  // ─────────────────────────────────────────────────────────────────
  async notifyAdminPricingEditSystemFailure(input: {
    deliveryId: string;
    errorCode: string;
    errorMessage: string;
    /** Optional: the new PI id if one was created (for NEW_PI_FAILED_UNKNOWN). */
    newPaymentIntentId?: string | null;
    /** Optional: Stripe error details for the audit trail. */
    stripeError?: string;
    stripeCode?: string;
    stripeDeclineCode?: string;
    reason?: string;
    narrative?: PricingEditNarrativeContext;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        status: true,
        customerId: true,
        customer: {
          select: {
            id: true,
            businessName: true,
            contactName: true,
            user: {
              select: { id: true, email: true, fullName: true, username: true },
            },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyAdminPricingEditSystemFailure: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminPricingEditSystemFailure: no admin users found in DB, skipping (delivery ${input.deliveryId}, code ${input.errorCode})`,
      );
      return null;
    }

    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const customerLabel =
      delivery.customer?.businessName ??
      delivery.customer?.contactName ??
      "Customer";

    const actorUser = delivery.customer?.user;
    const actorName =
      input.narrative?.actorName ??
      actorUser?.fullName ??
      actorUser?.username ??
      actorUser?.email ??
      "Unknown dealer";
    const actorEmail = input.narrative?.actorEmail ?? actorUser?.email ?? "unknown";
    const actorRole = input.narrative?.actorRole ?? "DEALER";

    // Build a narrative tailored to "system failure" — fewer steps than the
    // compensation case (we never reached the DB transaction), but the same
    // step-by-step shape so the admin immediately understands the sequence.
    const isConfigIssue = input.errorCode === "STRIPE_NOT_CONFIGURED";
    const severity = isConfigIssue ? "critical" : "warning";

    const failureSteps: PricingEditNarrativeStep[] = isConfigIssue
      ? [
          {
            step: 1,
            label: "Loaded delivery and validated status",
            outcome: "ok",
          },
          {
            step: 2,
            label:
              "Tried to reach Stripe to create a new PaymentIntent — STRIPE SERVICE IS NOT CONFIGURED ON THE SERVER",
            outcome: "failed",
            detail:
              "StripeService was not injected. This usually means STRIPE_SECRET_KEY is missing or the StripeModule failed to initialize. No dealer can edit pricing until this is fixed.",
          },
        ]
      : input.errorCode === "NEW_PI_FAILED_UNKNOWN" && input.newPaymentIntentId
        ? [
            {
              step: 1,
              label: "Loaded delivery and validated status",
              outcome: "ok",
            },
            {
              step: 2,
              label: "Validated the new quote provided by the dealer",
              outcome: "ok",
            },
            {
              step: 3,
              label: `Created a new Stripe PaymentIntent (${input.newPaymentIntentId}) — but Stripe returned an UNEXPECTED status`,
              outcome: "failed",
              detail: input.stripeError ?? input.errorMessage,
            },
            {
              step: 4,
              label: "Best-effort cleanup: tried to cancel the unexpected PI",
              outcome: "ok",
              detail:
                "Cleanup is best-effort; Stripe usually auto-releases these after 7 days. No DB row was ever written for this PI.",
            },
          ]
        : [
            {
              step: 1,
              label: "Loaded delivery and validated status",
              outcome: "ok",
            },
            {
              step: 2,
              label: "Validated the new quote provided by the dealer",
              outcome: "ok",
            },
            {
              step: 3,
              label:
                "Tried to create a new Stripe PaymentIntent — STRIPE API RETURNED AN ERROR",
              outcome: "failed",
              detail: input.stripeError ?? input.errorMessage,
            },
          ];

    const narrativeLines = this.buildPricingEditNarrativeLines({
      deliveryId: delivery.id,
      deliveryRef,
      status: delivery.status,
      customerLabel,
      actorName,
      actorEmail,
      actorRole,
      actorUserId: input.narrative?.actorUserId ?? actorUser?.id ?? null,
      reason: input.reason,
      oldPrice: input.narrative?.oldPrice,
      newPrice: input.narrative?.newPrice,
      oldQuoteId: input.narrative?.oldQuoteId,
      newQuoteId: input.narrative?.newQuoteId,
      oldPaymentIntentId: input.narrative?.oldPaymentIntentId,
      newPaymentIntentId: input.newPaymentIntentId ?? null,
      failureType: input.errorCode,
      failureSteps,
      adminAction: isConfigIssue
        ? [
            "1. Check that STRIPE_SECRET_KEY is set in the server environment.",
            "2. Check that the StripeModule is properly imported in the app module.",
            "3. Restart the server and verify the StripeService logs at startup.",
            "4. Once fixed, ask the dealer to retry the edit — no manual Stripe action needed.",
          ]
        : [
            "No immediate manual action is required — the original PaymentIntent is still active and the delivery is unchanged.",
            "If this error repeats across many deliveries, check the Stripe status page and server logs for a wider issue.",
            "If a new PaymentIntent was created with an unexpected status, you can inspect it in the Stripe dashboard:",
            ...(input.newPaymentIntentId
              ? [
                  `   https://dashboard.stripe.com/payments/${input.newPaymentIntentId}`,
                ]
              : []),
          ],
      closing:
        "The dealer saw a friendly error dialog and can retry. The original authorization (if any) is still active — no orphan hold was created.",
    });

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        driverId: null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.PAYMENT_FAILED,
        templateCode: "admin-pricing-edit-system-failure",
        toEmail: admin.email,
        subject: isConfigIssue
          ? `CRITICAL: Pricing edits broken — Stripe not configured (delivery #${deliveryRef})`
          : `Pricing edit system failure (${input.errorCode}) on delivery #${deliveryRef}`,
        body: [`Hi ${adminName},`, "", ...narrativeLines].join("\n"),
        payload: {
          deliveryId: delivery.id,
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
          newPaymentIntentId: input.newPaymentIntentId ?? null,
          stripeError: input.stripeError ?? null,
          stripeCode: input.stripeCode ?? null,
          stripeDeclineCode: input.stripeDeclineCode ?? null,
          reason: input.reason ?? null,
          severity,
          narrative: (input.narrative ?? null) as any,
          actorName,
          actorEmail,
          actorRole,
          customerLabel,
          deliveryRef,
          // Structured step-by-step data for the admin NotificationBell to
          // render as a visual timeline. Mirrors the compensation-failed
          // payload shape so the frontend PricingEditNarrativeCard can handle
          // both notification types with the same component.
          failureSteps: failureSteps as any,
          adminAction: (isConfigIssue
            ? [
                "Check that STRIPE_SECRET_KEY is set in the server environment.",
                "Check that the StripeModule is properly imported in the app module.",
                "Restart the server and verify the StripeService logs at startup.",
                "Once fixed, ask the dealer to retry the edit — no manual Stripe action needed.",
              ]
            : [
                "No immediate manual action is required — the original PaymentIntent is still active and the delivery is unchanged.",
                "If this error repeats across many deliveries, check the Stripe status page and server logs for a wider issue.",
                ...(input.newPaymentIntentId
                  ? [
                      `Inspect the new PaymentIntent in the Stripe dashboard: https://dashboard.stripe.com/payments/${input.newPaymentIntentId}`,
                    ]
                  : []),
              ]) as any,
          failureType: input.errorCode as any,
          oldPaymentIntentId: input.narrative?.oldPaymentIntentId ?? null,
          oldPrice: input.narrative?.oldPrice ?? null,
          newPrice: input.narrative?.newPrice ?? null,
          stripeDashboardUrl: input.newPaymentIntentId
            ? `https://dashboard.stripe.com/payments/${input.newPaymentIntentId}`
            : null,
        },
      }).catch((err: any) => {
        this.logger.error(
          `Failed to send pricing-edit-system-failure notification to admin ${admin.id} (${admin.email}): ${err.message}`,
        );
        return null;
      });
    });

    const results = await Promise.all(sendPromises);
    const sent = results.filter((r) => r !== null).length;
    this.logger.log(
      `notifyAdminPricingEditSystemFailure: sent to ${sent}/${admins.length} admin(s) for delivery ${input.deliveryId} (code ${input.errorCode})`,
    );
    return results[0];
  }

  // ─────────────────────────────────────────────────────────────────
  // Private helper: build the step-by-step narrative body shared by both
  // notifyAdminCompensationFailed and notifyAdminPricingEditSystemFailure.
  //
  // The narrative shape is exactly what the dealer-facing spec asked for:
  //
  //   "Dealer X (name) tried to edit pricing on delivery Y.
  //    They were changing the price from $A to $B.
  //    They provided this reason: '...'.
  //
  //    What the system did, step by step:
  //      1. ... ✓
  //      2. ... ✓
  //      3. ... ✗ FAILED: <error>
  //
  //    This needs you:
  //      1. ...
  //      2. ..."
  // ─────────────────────────────────────────────────────────────────
  private buildPricingEditNarrativeLines(
    ctx: PricingEditNarrativeInput,
  ): string[] {
    const lines: string[] = [];

    // ── Header: who tried to do what ────────────────────────────────────
    lines.push(
      `Dealer ${ctx.customerLabel} (actor: ${ctx.actorName} <${ctx.actorEmail}>, role: ${ctx.actorRole}) ` +
        `tried to edit pricing on delivery #${ctx.deliveryRef} (status: ${ctx.status}).`,
    );
    lines.push("");

    // ── What they tried to do ───────────────────────────────────────────
    lines.push("What they tried to do:");
    if (ctx.oldPrice != null && ctx.newPrice != null) {
      const delta = ctx.newPrice - ctx.oldPrice;
      const deltaStr =
        Math.abs(delta) < 0.001
          ? "no price change"
          : delta > 0
            ? `+$${delta.toFixed(2)}`
            : `-$${Math.abs(delta).toFixed(2)}`;
      lines.push(
        `  • Change the price from $${ctx.oldPrice.toFixed(2)} → $${ctx.newPrice.toFixed(2)} (${deltaStr}).`,
      );
    } else if (ctx.newPrice != null) {
      lines.push(`  • Set the price to $${ctx.newPrice.toFixed(2)}.`);
    }
    if (ctx.oldPickupAddress || ctx.newPickupAddress) {
      if (ctx.oldPickupAddress && ctx.newPickupAddress && ctx.oldPickupAddress !== ctx.newPickupAddress) {
        lines.push(`  • Change the pickup address:`);
        lines.push(`      From: ${ctx.oldPickupAddress}`);
        lines.push(`      To:   ${ctx.newPickupAddress}`);
      } else if (ctx.newPickupAddress) {
        lines.push(`  • Pickup: ${ctx.newPickupAddress}`);
      }
    }
    if (ctx.oldDropoffAddress || ctx.newDropoffAddress) {
      if (ctx.oldDropoffAddress && ctx.newDropoffAddress && ctx.oldDropoffAddress !== ctx.newDropoffAddress) {
        lines.push(`  • Change the drop-off address:`);
        lines.push(`      From: ${ctx.oldDropoffAddress}`);
        lines.push(`      To:   ${ctx.newDropoffAddress}`);
      } else if (ctx.newDropoffAddress) {
        lines.push(`  • Drop-off: ${ctx.newDropoffAddress}`);
      }
    }
    if (ctx.oldQuoteId && ctx.newQuoteId && ctx.oldQuoteId !== ctx.newQuoteId) {
      lines.push(`  • Switch from quote ${ctx.oldQuoteId} → ${ctx.newQuoteId}.`);
    }
    if (ctx.reason) {
      lines.push(`  • Reason provided: "${ctx.reason}"`);
    }
    lines.push("");

    // ── What the system did, step by step ───────────────────────────────
    lines.push("What the system did, step by step:");
    for (const step of ctx.failureSteps) {
      const marker = step.outcome === "ok" ? "✓" : step.outcome === "failed" ? "✗ FAILED" : "→";
      lines.push(`  ${step.step}. ${step.label} — ${marker}`);
      if (step.detail) {
        lines.push(`     → ${step.detail}`);
      }
    }
    lines.push("");

    // ── PaymentIntent ids involved (for Stripe dashboard lookup) ────────
    lines.push("PaymentIntent ids involved:");
    if (ctx.oldPaymentIntentId) {
      lines.push(`  • Old (still active): ${ctx.oldPaymentIntentId}`);
    }
    if (ctx.newPaymentIntentId) {
      lines.push(`  • New (orphaned): ${ctx.newPaymentIntentId}`);
    }
    if (!ctx.oldPaymentIntentId && !ctx.newPaymentIntentId) {
      lines.push("  • (none — no Stripe PaymentIntent was involved)");
    }
    lines.push("");

    // ── This needs you ──────────────────────────────────────────────────
    lines.push("This needs you:");
    for (const action of ctx.adminAction) {
      lines.push(`  ${action}`);
    }
    lines.push("");

    // ── Closing note ────────────────────────────────────────────────────
    if (ctx.closing) {
      lines.push(ctx.closing);
      lines.push("");
    }

    // ── Incident details footer (machine-readable for grep/email search) ──
    lines.push("---");
    lines.push("Incident details (machine-readable)");
    lines.push(`Delivery: #${ctx.deliveryRef} (${ctx.deliveryId})`);
    lines.push(`Dealer: ${ctx.customerLabel}`);
    lines.push(`Actor: ${ctx.actorName} <${ctx.actorEmail}> (role: ${ctx.actorRole})`);
    if (ctx.actorUserId) {
      lines.push(`Actor user id: ${ctx.actorUserId}`);
    }
    lines.push(`Status at time of edit: ${ctx.status}`);
    lines.push(`Failure type: ${ctx.failureType}`);
    lines.push(`Detected at: ${new Date().toISOString()}`);

    return lines;
  }

  // ─────────────────────────────────────────────────────────────────
  // Payment resilience admin notifications.
  //
  // These fire when the retry queues reach a state where admin action
  // is required. They complement the /admin/health endpoint (which
  // shows queue depths) — the endpoint is for monitoring, the emails
  // are for "you need to do something now" alerts.
  // ─────────────────────────────────────────────────────────────────

  /**
   * Notify admin when a usage report has PERMANENTLY_FAILED — the
   * InvoiceItem for that delivery was never created on Stripe, so the
   * weekly invoice won't include it. Admin must manually create the
   * InvoiceItem in the Stripe dashboard.
   *
   * Called by `scheduleUsageReportRetry` in PostpaidBillingService
   * after 5 failed retry attempts (~39h total).
   */
  async notifyAdminUsageReportPermanentlyFailed(input: {
    paymentId: string;
    deliveryId: string;
    attempts: number;
    lastError: string;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        pickupAddress: true,
        dropoffAddress: true,
        customerId: true,
        customer: {
          select: {
            id: true,
            businessName: true,
            contactName: true,
            contactEmail: true,
            stripeCustomerId: true,
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyAdminUsageReportPermanentlyFailed: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminUsageReportPermanentlyFailed: no admin users found, skipping`,
      );
      return null;
    }

    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const customerLabel =
      delivery.customer?.businessName ??
      delivery.customer?.contactName ??
      "Customer";
    const stripeCustomerRef = delivery.customer?.stripeCustomerId ?? "(none)";

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_COMMISSION_RECEIVED, // reuse — no dedicated enum
        templateCode: "admin-usage-report-permanently-failed",
        toEmail: admin.email,
        subject: `[ACTION REQUIRED] Usage report permanently failed — delivery #${deliveryRef}`,
        body: [
          `Hi ${adminName},`,
          "",
          `A postpaid delivery's usage report has permanently failed after ${input.attempts} retry attempts.`,
          "",
          "What this means:",
          "• The delivery was completed successfully (the customer got their service).",
          "• But the Stripe InvoiceItem for this delivery was NEVER created on Stripe.",
          "• The weekly invoice will NOT include this delivery — the money is lost unless you manually intervene.",
          "",
          "What you need to do:",
          "1. Log into the Stripe dashboard.",
          `2. Find customer: ${customerLabel} (Stripe customer: ${stripeCustomerRef}).`,
          `3. Manually create an InvoiceItem for $${delivery.customer ? '' : '??'} with the delivery details below.`,
          `4. The next weekly invoice will pick up the manually-created InvoiceItem.`,
          "",
          "---",
          "Delivery Details",
          `Delivery: #${deliveryRef} (${delivery.id})`,
          `Customer: ${customerLabel}`,
          `Pickup: ${delivery.pickupAddress}`,
          `Drop-off: ${delivery.dropoffAddress}`,
          "",
          "---",
          "Failure Details",
          `Payment ID: ${input.paymentId}`,
          `Attempts: ${input.attempts}`,
          `Last error: ${input.lastError}`,
          `Detected at: ${new Date().toISOString()}`,
          "---",
          "",
          "After you've created the InvoiceItem in Stripe, no further action is needed — the system will pick it up on the next weekly invoice cycle.",
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          paymentId: input.paymentId,
          attempts: input.attempts,
          lastError: input.lastError,
        },
      });
    });

    await Promise.all(sendPromises);
    this.logger.log(
      `notifyAdminUsageReportPermanentlyFailed: sent to ${admins.length} admin(s) for delivery ${input.deliveryId}`,
    );
    return true;
  }

  /**
   * Notify admin when a remainder charge (mid-trip card removal case)
   * has been marked UNCOLLECTIBLE — the customer removed their card
   * between startTrip and completeTrip, the remainder capture failed,
   * the daily retry cron tried for 7 days, and the customer never
   * re-added a card. Admin must manually invoice the customer.
   */
  async notifyAdminRemainderUncollectible(input: {
    paymentId: string;
    deliveryId: string;
    remainderAmount: number;
    dueAt: string;
  }) {
    const delivery = await this.prisma.deliveryRequest.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        pickupAddress: true,
        dropoffAddress: true,
        customerId: true,
        customer: {
          select: {
            id: true,
            businessName: true,
            contactName: true,
            contactEmail: true,
            user: { select: { email: true, fullName: true } },
          },
        },
      },
    });

    if (!delivery) {
      this.logger.warn(
        `notifyAdminRemainderUncollectible: delivery ${input.deliveryId} not found, skipping`,
      );
      return null;
    }

    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminRemainderUncollectible: no admin users found, skipping`,
      );
      return null;
    }

    const deliveryRef = delivery.id.slice(-6).toUpperCase();
    const customerLabel =
      delivery.customer?.businessName ??
      delivery.customer?.contactName ??
      delivery.customer?.user?.fullName ??
      "Customer";
    const customerEmail =
      delivery.customer?.user?.email ??
      delivery.customer?.contactEmail ??
      "(no email on file)";
    const amountStr = `$${Number(input.remainderAmount).toFixed(2)}`;

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: delivery.customerId,
        deliveryId: delivery.id,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_COMMISSION_RECEIVED, // reuse
        templateCode: "admin-remainder-uncollectible",
        toEmail: admin.email,
        subject: `[ACTION REQUIRED] Uncollectible remainder — ${amountStr} for prepaid delivery #${deliveryRef}`,
        body: [
          `Hi ${adminName},`,
          "",
          `A prepaid business delivery's remainder charge has been marked UNCOLLECTIBLE after 7 days of retry attempts.`,
          "",
          "What happened (prepaid hold + capture flow):",
          "• At trip start, the customer's saved card was used to capture the lock-in fee (e.g. $25 of $100).",
          "• Between trip start and trip completion, the customer removed their card from their account.",
          "• At trip completion, the system tried to capture the remainder ($75) but the saved card was gone.",
          "• The system retried the remainder charge daily for 7 days, but the customer never re-added a card.",
          "",
          "Note: This is NOT a postpaid weekly-invoice case. Postpaid deliveries are invoiced on the weekly cycle, not captured at completion. This delivery is prepaid — the customer pays upfront via Stripe hold + capture.",
          "",
          `What you need to do:`,
          "1. Contact the customer to arrange payment for the remaining balance.",
          `   Customer: ${customerLabel}`,
          `   Email: ${customerEmail}`,
          `   Amount owed: ${amountStr}`,
          "2. Once payment is arranged, manually create a Stripe PaymentIntent (or Invoice) for the amount + collect it.",
          "3. Mark the Payment row in our system as CAPTURED to clear the UNCOLLECTIBLE state. Set remainderChargeStatus to null + remainderAmount to null + remainderDueAt to null.",
          "",
          "---",
          "Delivery Details",
          `Delivery: #${deliveryRef} (${delivery.id})`,
          `Pickup: ${delivery.pickupAddress}`,
          `Drop-off: ${delivery.dropoffAddress}`,
          "",
          "---",
          "Failure Details",
          `Payment ID: ${input.paymentId}`,
          `Remainder amount: ${amountStr}`,
          `Due at: ${input.dueAt}`,
          `Marked uncollectible at: ${new Date().toISOString()}`,
          "---",
        ].join("\n"),
        payload: {
          deliveryId: delivery.id,
          paymentId: input.paymentId,
          remainderAmount: input.remainderAmount,
        },
      });
    });

    await Promise.all(sendPromises);
    this.logger.log(
      `notifyAdminRemainderUncollectible: sent to ${admins.length} admin(s) for delivery ${input.deliveryId}`,
    );
    return true;
  }

  // ─────────────────────────────────────────────────────────────────
  // Postpaid weekly-invoice payment failure lifecycle (dealer + admin).
  //
  // The dashboard banner (PostpaidStatusPanel) is only visible when the
  // dealer logs in — historically a failed weekly charge could restrict
  // an account with NO proactive message of any kind. These methods give
  // every failure milestone a push (email + bell via queueAndSend):
  //
  //   attempt 1   → "action needed" heads-up (retry is scheduled)
  //   attempt 2   → final warning (3rd failure pauses new deliveries)
  //   attempt 3+  → account restricted — how to self-serve unblock
  //
  // Written-off invoices (voided by admin / marked uncollectible by
  // Stripe after its final retry) notify the dealer their account is
  // active again, and alert admins with the money decision.
  // ─────────────────────────────────────────────────────────────────

  /**
   * Notify the dealer that their weekly postpaid invoice charge failed.
   * Called from PostpaidBillingService.handleInvoicePaymentFailed.
   *
   * Graduated copy mirrors the dashboard banners exactly, so email and
   * UI never disagree about severity:
   *   • attempt 1: heads-up + auto-retry date + "update your card now"
   *   • attempt 2: final warning — 3rd failure pauses new deliveries
   *   • attempt 3+/critical: account restricted + self-serve unblock path
   *
   * Transient errors (processing_error etc.) never reach this method —
   * the caller filters them out, matching the "no banner" UI behavior.
   *
   * Idempotency is the CALLER's job (it dedupes Stripe webhook
   * redeliveries by comparing attemptCount against the stored Payment
   * rows before invoking this).
   */
  async notifyDealerInvoicePaymentFailed(input: {
    customerId: string;
    attemptCount: number;
    amountDollars?: number | null;
    failureReason?: string | null;
    nextRetryAt?: string | null;
    restricted: boolean;
    critical?: boolean;
  }) {
    const dealer = await this.prisma.customer.findUnique({
      where: { id: input.customerId },
      select: {
        id: true,
        businessName: true,
        contactName: true,
        contactEmail: true,
        user: { select: { email: true, fullName: true } },
      },
    });

    if (!dealer) {
      this.logger.warn(
        `notifyDealerInvoicePaymentFailed: customer ${input.customerId} not found, skipping`,
      );
      return null;
    }

    const toEmail =
      dealer.user?.email ?? dealer.contactEmail ?? null;
    if (!toEmail) {
      this.logger.warn(
        `notifyDealerInvoicePaymentFailed: dealer ${dealer.id} has no email on file, skipping`,
      );
      return null;
    }

    const displayName =
      dealer.user?.fullName ??
      dealer.contactName ??
      dealer.businessName ??
      "there";

    const attempt = input.attemptCount;
    const amountStr =
      input.amountDollars != null && input.amountDollars > 0
        ? `$${Number(input.amountDollars).toFixed(2)}`
        : null;
    const amountLine = amountStr
      ? `We tried to charge ${amountStr} for your weekly invoice, but the charge did not go through.`
      : `We tried to charge your weekly invoice, but the charge did not go through.`;
    const reasonLine =
      !input.critical && input.failureReason
        ? [`Reason: ${input.failureReason}`, ""]
        : [];
    const retryLine = input.nextRetryAt
      ? `Next automatic retry: ${new Date(input.nextRetryAt).toLocaleDateString(
          "en-US",
          { weekday: "long", month: "long", day: "numeric" },
        )}.`
      : null;

    let subject: string;
    let body: (string | null)[];

    if (input.restricted) {
      // 3rd+ consecutive failure (or a critical code) — account restricted.
      subject =
        "Account restricted — new deliveries are paused until your balance is paid";
      body = [
        `Hi ${displayName},`,
        "",
        `We tried charging your card ${attempt} ${attempt === 1 ? "time" : "times"} and every attempt failed. New deliveries are paused until the balance is paid.`,
        "",
        amountLine,
        ...reasonLine,
        "Your outstanding balance is still due — completing this payment re-enables your account automatically.",
        "",
        "How to fix this (takes about a minute):",
        "1. Log in and open Settings → Payment method.",
        "2. Add a new card (or update the saved one).",
        "3. That's it — we retry failed charges daily, and the moment one succeeds your account is re-enabled automatically. No support ticket needed.",
        "",
        retryLine,
        "",
        "If you keep seeing failures after updating your card, or you need to deliver urgently, contact support and we can retry the charge right away.",
        "",
        "— 101 Drivers Billing",
      ];
    } else if (attempt >= 2) {
      // 2nd consecutive failure — final warning before restriction.
      subject =
        "2nd payment failure — update your card before the next retry";
      body = [
        `Hi ${displayName},`,
        "",
        `Your weekly invoice payment has failed for the 2nd consecutive time.`,
        "",
        amountLine,
        ...reasonLine,
        "Important: after a 3rd consecutive failure, new deliveries are paused until the balance is paid.",
        "",
        "What to do now:",
        "1. Open Settings → Payment method.",
        "2. Update your card (or add a different one).",
        retryLine ? `3. ${retryLine} The retry will charge the card you have saved at that moment.` : "3. We retry automatically — the retry charges whatever card is saved at that moment.",
        "",
        "If you believe the charge should have gone through, your bank may be blocking it — a quick call to them usually clears it up.",
        "",
        "— 101 Drivers Billing",
      ];
    } else {
      // 1st failure — heads-up, no alarm.
      subject = "Action needed — your weekly payment attempt failed";
      body = [
        `Hi ${displayName},`,
        "",
        amountLine,
        ...reasonLine,
        "No panic needed — we retry failed charges automatically.",
        ...(retryLine ? [retryLine] : []),
        "",
        "To make sure the retry succeeds, update your card now:",
        "1. Open Settings → Payment method.",
        "2. Check the saved card is valid and has available funds (or add a different one).",
        "",
        "Your outstanding balance for completed deliveries is unaffected and remains due on your weekly invoice.",
        "",
        "— 101 Drivers Billing",
      ];
    }

    return this.queueAndSend({
      customerId: dealer.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_FAILED,
      templateCode: "dealer-invoice-payment-failed",
      toEmail,
      subject,
      body: [...body.filter((l) => l !== null)].join("\n"),
      payload: {
        attemptCount: attempt,
        amountDollars: input.amountDollars ?? null,
        restricted: input.restricted,
        critical: input.critical ?? false,
        nextRetryAt: input.nextRetryAt ?? null,
      },
    });
  }

  /**
   * Notify the dealer that a failed weekly invoice has been closed out —
   * either VOIDED by an admin (debt cancelled) or marked uncollectible by
   * Stripe after its final retry (collection given up). Both outcomes
   * auto-unfreeze the account, so the email doubles as the
   * "you're unblocked" message. Called from the invoice.voided /
   * invoice.marked_uncollectible webhook handlers.
   */
  async notifyDealerInvoiceResolved(input: {
    customerId: string;
    outcome: "cancelled" | "written_off";
    amountDollars?: number | null;
  }) {
    const dealer = await this.prisma.customer.findUnique({
      where: { id: input.customerId },
      select: {
        id: true,
        businessName: true,
        contactName: true,
        contactEmail: true,
        user: { select: { email: true, fullName: true } },
      },
    });

    if (!dealer) {
      this.logger.warn(
        `notifyDealerInvoiceResolved: customer ${input.customerId} not found, skipping`,
      );
      return null;
    }

    const toEmail = dealer.user?.email ?? dealer.contactEmail ?? null;
    if (!toEmail) {
      this.logger.warn(
        `notifyDealerInvoiceResolved: dealer ${dealer.id} has no email on file, skipping`,
      );
      return null;
    }

    const displayName =
      dealer.user?.fullName ??
      dealer.contactName ??
      dealer.businessName ??
      "there";
    const amountStr =
      input.amountDollars != null && input.amountDollars > 0
        ? `$${Number(input.amountDollars).toFixed(2)}`
        : null;

    const cancelled = input.outcome === "cancelled";
    const subject = cancelled
      ? "Your weekly invoice has been cancelled — your account is active again"
      : "Payment issue resolved — your account is active again";
    const body = [
      `Hi ${displayName},`,
      "",
      cancelled
        ? `The weekly invoice that failed to charge${amountStr ? ` (${amountStr})` : ""} has been cancelled by our team.`
        : `The charge we were unable to collect${amountStr ? ` (${amountStr})` : ""} has been closed by our payment provider after repeated attempts.`,
      "",
      cancelled
        ? "Any failed charges on that invoice have been cleared — no payment is due for it."
        : "Your account is active again and new deliveries are enabled. Our billing team may contact you separately about the outstanding balance.",
      "",
      "You can create deliveries again right away — no further action is needed on your part.",
      "",
      "— 101 Drivers Billing",
    ].join("\n");

    return this.queueAndSend({
      customerId: dealer.id,
      channel: EnumNotificationEventChannel.EMAIL,
      type: EnumNotificationEventType.PAYMENT_FAILED, // same payment domain — no dedicated enum
      templateCode: "dealer-invoice-resolved",
      toEmail,
      subject,
      body,
      payload: {
        outcome: input.outcome,
        amountDollars: input.amountDollars ?? null,
      },
    });
  }

  /**
   * Alert admins that a postpaid weekly invoice was written off — either
   * explicitly voided (an admin cancelled it in the Stripe dashboard) or
   * marked uncollectible by Stripe after its final retry. Both paths
   * auto-unfreeze the dealer, so this email is the money-decision prompt:
   * forgive it, collect manually, or re-freeze the dealer.
   */
  async notifyAdminInvoiceWrittenOff(input: {
    invoiceId: string;
    customerId?: string | null;
    amountDollars?: number | null;
    reason: "voided" | "uncollectible";
  }) {
    const admins = await this.prisma.user.findMany({
      where: { roles: EnumUserRoles.ADMIN },
      select: { id: true, email: true, fullName: true, username: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `notifyAdminInvoiceWrittenOff: no admin users found, skipping`,
      );
      return null;
    }

    let dealerLabel = "(unknown dealer)";
    let dealerEmail = "(no email on file)";
    if (input.customerId) {
      const dealer = await this.prisma.customer.findUnique({
        where: { id: input.customerId },
        select: {
          businessName: true,
          contactName: true,
          contactEmail: true,
          user: { select: { email: true } },
        },
      });
      if (dealer) {
        dealerLabel =
          dealer.businessName ?? dealer.contactName ?? dealerLabel;
        dealerEmail = dealer.user?.email ?? dealer.contactEmail ?? dealerEmail;
      }
    }

    const amountStr =
      input.amountDollars != null && input.amountDollars > 0
        ? `$${Number(input.amountDollars).toFixed(2)}`
        : "(unknown amount)";
    const voided = input.reason === "voided";

    const sendPromises = admins.map((admin) => {
      const adminName = admin.fullName || admin.username || "admin";
      return this.queueAndSend({
        actorUserId: admin.id,
        customerId: input.customerId ?? null,
        channel: EnumNotificationEventChannel.EMAIL,
        type: EnumNotificationEventType.ADMIN_COMMISSION_RECEIVED, // reuse — no dedicated enum
        templateCode: "admin-invoice-written-off",
        toEmail: admin.email,
        subject: `[BILLING] Weekly invoice ${voided ? "voided" : "marked uncollectible"} — ${amountStr} — ${dealerLabel} auto-unfroze`,
        body: [
          `Hi ${adminName},`,
          "",
          voided
            ? `A postpaid weekly invoice has been VOIDED (cancelled) in Stripe — the debt on it no longer exists.`
            : `Stripe has given up retrying a postpaid weekly invoice and marked it UNCOLLECTIBLE — it will never be charged automatically.`,
          "",
          "What the system did automatically:",
          "• Marked the invoice's Payment rows " + (voided ? "as VOIDED (excluded from outstanding balance)." : "as they were (still showing the failed state for the record)."),
          "• Auto-unfroze the dealer's account (they can create deliveries again).",
          "• Sent the dealer a resolution notice.",
          "",
          "The money decision is now yours:",
          voided
            ? "• If the void was intentional (goodwill / error correction) — nothing to do."
            : "• Forgive the debt — nothing to do (consider voiding the Payment rows so history matches).",
          "• Collect manually — arrange payment with the dealer outside the weekly cycle, or manually create the charge in Stripe.",
          "• Re-freeze the dealer if you'd rather pause them until this is settled (Admin → dealer detail → Freeze).",
          "",
          "---",
          "Details",
          `Invoice: ${input.invoiceId}`,
          `Dealer: ${dealerLabel}`,
          `Dealer email: ${dealerEmail}`,
          `Amount: ${amountStr}`,
          `Reason: ${voided ? "invoice.voided" : "invoice.marked_uncollectible"}`,
          `Detected at: ${new Date().toISOString()}`,
          "---",
        ].join("\n"),
        payload: {
          invoiceId: input.invoiceId,
          customerId: input.customerId ?? null,
          amountDollars: input.amountDollars ?? null,
          reason: input.reason,
        },
      });
    });

    await Promise.all(sendPromises);
    this.logger.log(
      `notifyAdminInvoiceWrittenOff: sent to ${admins.length} admin(s) for invoice ${input.invoiceId} (${input.reason})`,
    );
    return true;
  }
}

// ─────────────────────────────────────────────────────────────────
// Types shared by the pricing-edit admin notifications.
// ─────────────────────────────────────────────────────────────────

/**
 * Step-by-step description of one phase of the pricing edit flow.
 * Used by buildPricingEditNarrativeLines to render a narrative like:
 *   "1. Loaded delivery — ✓
 *    2. Created new PI — ✗ FAILED: <detail>"
 */
export interface PricingEditNarrativeStep {
  step: number;
  label: string;
  outcome: "ok" | "failed" | "skipped";
  detail?: string;
}

/**
 * Optional richer context passed by the pricing edit engine to the admin
 * notifications. All fields are optional so older callers still work.
 */
export interface PricingEditNarrativeContext {
  actorUserId?: string | null;
  actorName?: string;
  actorEmail?: string;
  actorRole?: string;
  oldPrice?: number | null;
  newPrice?: number;
  oldQuoteId?: string | null;
  newQuoteId?: string;
  oldPaymentIntentId?: string | null;
  oldPickupAddress?: string;
  oldDropoffAddress?: string;
  newPickupAddress?: string;
  newDropoffAddress?: string;
}

/**
 * Internal shape consumed by buildPricingEditNarrativeLines.
 */
interface PricingEditNarrativeInput {
  deliveryId: string;
  deliveryRef: string;
  status: string;
  customerLabel: string;
  actorName: string;
  actorEmail: string;
  actorRole: string;
  actorUserId: string | null;
  reason?: string;
  oldPrice?: number | null;
  newPrice?: number;
  oldQuoteId?: string | null;
  newQuoteId?: string;
  oldPaymentIntentId?: string | null;
  newPaymentIntentId?: string | null;
  oldPickupAddress?: string;
  oldDropoffAddress?: string;
  newPickupAddress?: string;
  newDropoffAddress?: string;
  failureType: string;
  failureSteps: PricingEditNarrativeStep[];
  adminAction: string[];
  closing?: string;
}