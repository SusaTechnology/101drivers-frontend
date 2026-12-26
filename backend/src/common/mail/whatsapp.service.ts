import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

/**
 * WhatsApp channel client — WhatsApp Business Cloud API (Meta Graph).
 *
 * Sends plain-text WhatsApp messages from the business number to any
 * recipient (here: the ops phone on every new signup / delivery request /
 * driver application).
 *
 * Required env (skip + log when absent — same contract as MailService):
 *   WHATSAPP_TOKEN            — Meta access token with whatsapp_business_messaging
 *   WHATSAPP_PHONE_NUMBER_ID  — the BUSINESS number's phone-number-id (not the phone)
 *
 * NOTE on business-initiated messages: Meta only delivers free-form text
 * inside a 24h customer-service window. For the ops phone that means the
 * owner must have sent the business WhatsApp number a message (once, or
 * within the last 24h — "re-engagement"). Outside the window Meta rejects
 * with code 131047; we log that clearly instead of failing anything.
 *
 * Contract mirrors MailService/OpsNotificationService: sendText() NEVER
 * throws — every failure is caught, logged, and swallowed so a dead
 * WhatsApp channel can never break a signup or booking.
 */
@Injectable()
export class WhatsAppService {
  private readonly logger = new Logger(WhatsAppService.name);
  private readonly token: string | undefined;
  private readonly phoneNumberId: string | undefined;
  private readonly apiVersion: string;

  constructor(private readonly configService: ConfigService) {
    this.token = this.configService.get<string>("WHATSAPP_TOKEN");
    this.phoneNumberId = this.configService.get<string>(
      "WHATSAPP_PHONE_NUMBER_ID"
    );
    this.apiVersion =
      this.configService.get<string>("WHATSAPP_API_VERSION") ?? "v21.0";
    if (this.isConfigured) {
      this.logger.log(
        `WhatsApp channel configured (phone-number-id ${this.phoneNumberId})`
      );
    } else {
      this.logger.warn(
        "WhatsApp channel NOT configured — set WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID to enable"
      );
    }
  }

  get isConfigured(): boolean {
    return Boolean(this.token && this.phoneNumberId);
  }

  /**
   * Send one plain-text WhatsApp message. Resolves whether or not Meta
   * accepted it — failures are logged, never thrown.
   */
  async sendText(to: string, body: string): Promise<void> {
    if (!this.isConfigured) {
      this.logger.warn(
        `WhatsApp send skipped (not configured): would message ${to}`
      );
      return;
    }
    const url = `https://graph.facebook.com/${this.apiVersion}/${this.phoneNumberId}/messages`;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to,
            type: "text",
            text: { preview_url: false, body },
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        // Meta error payload: { error: { message, code, ... } } — log it
        // (131047 = re-engagement/24h-window; 133016 etc. = template/policy).
        let detail = `${res.status} ${res.statusText}`;
        try {
          const payload: any = await res.json();
          if (payload?.error) {
            detail = `${payload.error.code ?? res.status} ${payload.error.message ?? ""}`.trim();
          }
        } catch {
          /* keep status-line detail */
        }
        this.logger.warn(
          `WhatsApp send rejected for ${to}: ${detail}`
        );
        return;
      }
      this.logger.log(`WhatsApp message sent to ${to}`);
    } catch (err: any) {
      this.logger.warn(
        `WhatsApp send failed for ${to}: ${err?.message ?? err}`
      );
    }
  }
}
