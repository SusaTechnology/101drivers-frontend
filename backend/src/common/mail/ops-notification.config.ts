/**
 * THE single place where ops-notification recipients live.
 *
 * To change where ops notifications go (email inboxes and/or the WhatsApp
 * phone), edit the defaults here — or set the matching env vars in .env /
 * the deployment environment (env always wins over these defaults):
 *
 *   OPS_NOTIFY_EMAILS    — comma-separated inbox list
 *   OPS_NOTIFY_WHATSAPP  — one phone number in E.164 (+14243132168)
 *
 * Nothing else in the codebase hardcodes a recipient: both channels
 * (OpsNotificationService → MailService + WhatsAppService) read from here.
 */
export const OPS_NOTIFICATION_ENV_KEYS = {
  emails: "OPS_NOTIFY_EMAILS",
  whatsapp: "OPS_NOTIFY_WHATSAPP",
} as const;

export const OPS_NOTIFICATION_DEFAULTS = {
  /** Ops inbox pair (email channel). */
  emails: "info@101drivers.com, sisu@101drivers.com",
  /** Ops WhatsApp phone (WhatsApp channel) — E.164, no spaces/parens. */
  whatsapp: "+14243132168",
} as const;

/** Normalize a pasted phone ("+1 (424) 313-2168") to E.164 "+14243132168". */
export function normalizeWhatsappPhone(raw: string): string {
  const digits = raw.replace(/[^\d]/g, "");
  return digits ? `+${digits}` : "";
}
