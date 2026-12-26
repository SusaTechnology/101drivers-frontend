import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { MailService } from "./mail.service";
import { WhatsAppService } from "./whatsapp.service";
import {
  OPS_NOTIFICATION_DEFAULTS,
  OPS_NOTIFICATION_ENV_KEYS,
  normalizeWhatsappPhone,
} from "./ops-notification.config";
import { PrismaService } from "../../prisma/prisma.service";

/**
 * Centralized instant ops notifications — ONE dispatcher, TWO channels.
 *
 * Every NEW customer signup, NEW delivery request and NEW independent
 * driver application triggers one notification that fans out to:
 *   • EMAIL     → ops inbox pair (info@101drivers.com + sisu@101drivers.com)
 *   • WHATSAPP  → the ops phone (+14243132168)
 * Recipients (both channels) live in ONE place: ops-notification.config.ts
 * (overridable via OPS_NOTIFY_EMAILS / OPS_NOTIFY_WHATSAPP env vars).
 *
 * Contract: every notify*() method is FIRE-AND-FORGET. It never throws
 * and callers never await it — a failed or unconfigured channel (SMTP or
 * WhatsApp) must never delay or break a signup/booking. A channel that is
 * not configured is logged and skipped; a channel failure never affects
 * the other channel.
 */

/** One body row: [label, value] — null/undefined/"" rows are dropped. */
type DetailRow = [string, string | number | null | undefined];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Ops reads these in Pacific time — the platform's home timezone.
const LA_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  dateStyle: "medium",
  timeStyle: "short",
});

@Injectable()
export class OpsNotificationService {
  private readonly logger = new Logger(OpsNotificationService.name);
  private readonly recipients: string[];
  private readonly whatsappTo: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly whatsappService: WhatsAppService,
    private readonly prisma: PrismaService
  ) {
    this.recipients = (
      this.configService.get<string>(OPS_NOTIFICATION_ENV_KEYS.emails) ??
      OPS_NOTIFICATION_DEFAULTS.emails
    )
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    this.whatsappTo = normalizeWhatsappPhone(
      this.configService.get<string>(OPS_NOTIFICATION_ENV_KEYS.whatsapp) ??
        OPS_NOTIFICATION_DEFAULTS.whatsapp
    );
    this.logger.log(
      `Ops notifications → email: ${this.recipients.join(", ")} | whatsapp: ${this.whatsappTo}`
    );
  }

  /** Format a timestamp/Date for the email body (Pacific time). */
  private fmtDate(value: Date | string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return `${LA_TIME.format(d)} PT`;
  }

  /**
   * Dispatch ONE ops notification to BOTH channels from a single place.
   * Email and WhatsApp are independent: a failure (or missing config) in
   * one never touches the other, and neither can throw out of queue().
   */
  private queue(subject: string, rows: DetailRow[]): void {
    const present = rows.filter(
      ([, v]) => v !== null && v !== undefined && String(v).trim() !== ""
    );
    const text = present.map(([k, v]) => `${k}: ${v}`).join("\n");

    // ── Channel 1: email → ops inbox pair ────────────────────────────
    if (!this.mailService.isConfigured) {
      this.logger.warn(
        `Ops notification skipped (SMTP not configured): "${subject}"`
      );
    } else {
      const html = `
        <div style="font-family: Arial, sans-serif; line-height: 1.5; color: #111; max-width: 640px; margin: 0 auto;">
          <h2 style="font-size: 18px; margin: 0 0 12px;">${escapeHtml(subject)}</h2>
          <table style="border-collapse: collapse; width: 100%;">
            ${present
              .map(
                ([k, v]) => `
              <tr>
                <td style="border: 1px solid #e2e2e2; padding: 6px 10px; background: #f6f6f6; font-weight: bold; width: 180px;">${escapeHtml(k)}</td>
                <td style="border: 1px solid #e2e2e2; padding: 6px 10px;">${escapeHtml(String(v))}</td>
              </tr>`
              )
              .join("")}
          </table>
        </div>
      `;
      // Belt-and-braces: a channel implementation that throws
      // synchronously (bad SDK, stub) can never escape into the caller.
      try {
        this.mailService
          .sendMail({ to: this.recipients.join(", "), subject, text, html })
          .then(() => this.logger.log(`Ops email sent: "${subject}"`))
          .catch((err: any) =>
            this.logger.warn(
              `Ops email failed: "${subject}" — ${err?.message ?? err}`
            )
          );
      } catch (err: any) {
        this.logger.warn(
          `Ops email failed: "${subject}" — ${err?.message ?? err}`
        );
      }
    }

    // ── Channel 2: WhatsApp → ops phone ─────────────────────────────
    if (!this.whatsappTo) {
      this.logger.warn(
        `Ops notification skipped (no WhatsApp recipient): "${subject}"`
      );
      return;
    }
    if (!this.whatsappService.isConfigured) {
      this.logger.warn(
        `Ops notification skipped (WhatsApp not configured): "${subject}"`
      );
      return;
    }
    // WhatsApp body = headline + the same plain-text rows.
    const waBody = `*${subject}*\n\n${text}`;
    try {
      this.whatsappService
        .sendText(this.whatsappTo, waBody)
        .then(() => this.logger.log(`Ops WhatsApp sent: "${subject}"`))
        .catch((err: any) =>
          this.logger.warn(
            `Ops WhatsApp failed: "${subject}" — ${err?.message ?? err}`
          )
        );
    } catch (err: any) {
      this.logger.warn(
        `Ops WhatsApp failed: "${subject}" — ${err?.message ?? err}`
      );
    }
  }

  /** New customer signup (private or business/dealer). */
  notifyNewCustomerSignup(details: {
    kind: "private" | "business";
    name?: string | null;
    company?: string | null;
    email?: string | null;
    phone?: string | null;
  }): void {
    const who = details.company || details.name || details.email || "unknown";
    this.queue(`New customer signup — ${who}`, [
      [
        "Type",
        details.kind === "business"
          ? "Business customer (dealer)"
          : "Private customer",
      ],
      ["Name", details.name],
      ["Company", details.company],
      ["Contact email", details.email],
      ["Contact phone", details.phone],
      ["Signed up at", this.fmtDate(new Date())],
    ]);
  }

  /** New independent driver application (driver signup submitted). */
  notifyNewDriverApplication(details: {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    city?: string | null;
    zip?: string | null;
  }): void {
    const who = details.name || details.email || "unknown";
    this.queue(`New independent driver application — ${who}`, [
      ["Name", details.name],
      ["Contact email", details.email],
      ["Contact phone", details.phone],
      ["Preferred city", details.city],
      ["Home ZIP", details.zip],
      ["Applied at", this.fmtDate(new Date())],
    ]);
  }

  /** New delivery request (dealer direct, draft promotion, or individual funnel). */
  async notifyNewDeliveryRequest(details: {
    deliveryId: string;
    status?: string | null;
    pickup?: string | null;
    dropoff?: string | null;
    pickupWindowStart?: Date | string | null;
    dropoffWindowStart?: Date | string | null;
    customerId?: string | null;
    customerName?: string | null;
  }): Promise<void> {
    // Best-effort customer enrichment — never fails the notification.
    let customerName = details.customerName ?? null;
    let company: string | null = null;
    let contactPhone: string | null = null;
    let contactEmail: string | null = null;
    if (details.customerId) {
      try {
        const customer = await this.prisma.customer.findUnique({
          where: { id: details.customerId },
          select: {
            businessName: true,
            contactName: true,
            contactPhone: true,
            phone: true,
            user: { select: { email: true, fullName: true } },
          },
        });
        if (customer) {
          company = customer.businessName ?? null;
          customerName =
            customerName ??
            customer.contactName ??
            customer.user?.fullName ??
            null;
          contactPhone = customer.contactPhone ?? customer.phone ?? null;
          contactEmail = customer.user?.email ?? null;
        }
      } catch (err: any) {
        this.logger.warn(
          `Customer enrichment failed for ops notification (delivery ${details.deliveryId}): ${err?.message ?? err}`
        );
      }
    }

    const pickup = details.pickup || "unknown";
    const dropoff = details.dropoff || "unknown";
    this.queue(`New delivery request — ${pickup} → ${dropoff}`, [
      ["Request ID", details.deliveryId],
      ["Status", details.status],
      ["Pickup address", details.pickup],
      ["Drop-off address", details.dropoff],
      ["Pickup window", this.fmtDate(details.pickupWindowStart)],
      ["Drop-off window", this.fmtDate(details.dropoffWindowStart)],
      ["Customer", customerName],
      ["Company", company],
      ["Contact phone", contactPhone],
      ["Contact email", contactEmail],
      ["Requested at", this.fmtDate(new Date())],
    ]);
  }
}
