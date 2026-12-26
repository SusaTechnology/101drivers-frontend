// Unit tests for OpsNotificationService — the instant ops emails to
// info@/sisu@ on new signups / delivery requests / driver applications.
//
// Contract under test:
//  • one sendMail call to BOTH inboxes (OPS_NOTIFY_EMAILS overridable)
//  • subject + body carry the key details (name, company, contact,
//    pickup/drop-off, date) — null/empty rows are dropped
//  • customer enrichment is best-effort: a prisma failure still sends
//  • fire-and-forget: notify*() never throws, never rejects — a dead
//    SMTP must never break a signup or booking
//  • SMTP not configured → skipped cleanly (no send)
import { ConfigService } from "@nestjs/config";

import { MailService } from "./mail.service";
import { OpsNotificationService } from "./ops-notification.service";
import { WhatsAppService } from "./whatsapp.service";
import { PrismaService } from "../../prisma/prisma.service";

/** Flush fire-and-forget promises (queue() runs off the hot path). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

type BuildOpts = {
  configured?: boolean;
  sendMail?: jest.Mock;
  customer?: any;
  customerError?: Error;
  overrideEmails?: string;
  overrideWhatsApp?: string;
  waConfigured?: boolean;
  sendText?: jest.Mock;
};

const buildOps = (opts: BuildOpts = {}) => {
  const config = {
    get: jest.fn((key: string) =>
      key === "OPS_NOTIFY_EMAILS"
        ? opts.overrideEmails
        : key === "OPS_NOTIFY_WHATSAPP"
          ? opts.overrideWhatsApp
          : undefined
    ),
  };
  const mail = {
    isConfigured: opts.configured ?? true,
    sendMail:
      opts.sendMail ?? jest.fn().mockResolvedValue(undefined),
  };
  const wa = {
    isConfigured: opts.waConfigured ?? true,
    sendText:
      opts.sendText ?? jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    customer: {
      findUnique: jest.fn().mockImplementation(() =>
        opts.customerError
          ? Promise.reject(opts.customerError)
          : Promise.resolve(opts.customer ?? null)
      ),
    },
  };
  const ops = new OpsNotificationService(
    config as unknown as ConfigService,
    mail as unknown as MailService,
    wa as unknown as WhatsAppService,
    prisma as unknown as PrismaService
  );
  return { ops, mail, wa, prisma };
};

describe("OpsNotificationService", () => {
  describe("recipients", () => {
    it("sends ONE email to both default inboxes AND one WhatsApp to the ops phone", async () => {
      const { ops, mail, wa } = buildOps();

      ops.notifyNewCustomerSignup({
        kind: "private",
        name: "Dana Private",
        email: "dana@example.com",
      });
      await flush();

      expect(mail.sendMail).toHaveBeenCalledTimes(1);
      expect(mail.sendMail.mock.calls[0][0].to).toBe(
        "info@101drivers.com, sisu@101drivers.com"
      );
      // WhatsApp channel fires alongside — same event, same dispatch.
      expect(wa.sendText).toHaveBeenCalledTimes(1);
      expect(wa.sendText.mock.calls[0][0]).toBe("+14243132168");
    });

    it("honours the OPS_NOTIFY_WHATSAPP override (normalized to E.164)", async () => {
      const { ops, wa } = buildOps({
        overrideWhatsApp: "+1 (424) 555-0000",
      });

      ops.notifyNewCustomerSignup({ kind: "private", name: "X" });
      await flush();

      expect(wa.sendText).toHaveBeenCalledTimes(1);
      expect(wa.sendText.mock.calls[0][0]).toBe("+14245550000");
    });

    it("honours the OPS_NOTIFY_EMAILS override (trimmed, comma-split)", async () => {
      const { ops, mail } = buildOps({
        overrideEmails: " ops1@example.com ,ops2@example.com,",
      });

      ops.notifyNewDriverApplication({ name: "Chris Driver" });
      await flush();

      expect(mail.sendMail).toHaveBeenCalledTimes(1);
      expect(mail.sendMail.mock.calls[0][0].to).toBe(
        "ops1@example.com, ops2@example.com"
      );
    });
  });

  describe("whatsapp channel", () => {
    it("WhatsApp body = bold headline + the same detail rows", async () => {
      const { ops, wa } = buildOps();

      ops.notifyNewDriverApplication({
        name: "Chris Driver",
        email: "chris@example.com",
        zip: "90012",
      });
      await flush();

      const [to, body] = wa.sendText.mock.calls[0];
      expect(to).toBe("+14243132168");
      expect(body).toContain("*New independent driver application — Chris Driver*");
      expect(body).toContain("Name: Chris Driver");
      expect(body).toContain("Home ZIP: 90012");
      expect(body).toContain("Applied at:");
    });

    it("WhatsApp failing (rejected OR sync-throwing) never affects email or throws", async () => {
      const sendText = jest
        .fn()
        .mockRejectedValue(new Error("WhatsApp API down"));
      const { ops, mail } = buildOps({ sendText });

      expect(() =>
        ops.notifyNewCustomerSignup({ kind: "business", name: "X" })
      ).not.toThrow();
      await flush();

      // Email channel went out untouched.
      expect(mail.sendMail).toHaveBeenCalledTimes(1);

      // And a badly-behaved channel that throws synchronously is contained.
      const syncThrow = jest.fn(() => {
        throw new Error("sync boom");
      });
      const { ops: ops2 } = buildOps({ sendText: syncThrow as any });
      expect(() =>
        ops2.notifyNewCustomerSignup({ kind: "private", name: "Y" })
      ).not.toThrow();
    });

    it("WhatsApp not configured → skipped, email still sent", async () => {
      const { ops, mail, wa } = buildOps({ waConfigured: false });

      ops.notifyNewCustomerSignup({ kind: "private", name: "X" });
      await flush();

      expect(wa.sendText).not.toHaveBeenCalled();
      expect(mail.sendMail).toHaveBeenCalledTimes(1);
    });
  });

  describe("customer signup", () => {
    it("business signup: subject carries the company, body carries name/company/contact", async () => {
      const { ops, mail } = buildOps();

      ops.notifyNewCustomerSignup({
        kind: "business",
        name: "Mike Dealer",
        company: "Bay Auto Sales",
        email: "mike@bayauto.example",
        phone: "+1 650 555 0199",
      });
      await flush();

      const arg = mail.sendMail.mock.calls[0][0];
      expect(arg.subject).toBe("New customer signup — Bay Auto Sales");
      expect(arg.text).toContain("Type: Business customer (dealer)");
      expect(arg.text).toContain("Name: Mike Dealer");
      expect(arg.text).toContain("Company: Bay Auto Sales");
      expect(arg.text).toContain("Contact email: mike@bayauto.example");
      expect(arg.text).toContain("Contact phone: +1 650 555 0199");
      expect(arg.text).toContain("Signed up at:");
      expect(arg.html).toContain("Bay Auto Sales");
    });

    it("private signup: labelled private, no company row", async () => {
      const { ops, mail } = buildOps();

      ops.notifyNewCustomerSignup({
        kind: "private",
        name: "Dana Private",
        email: "dana@example.com",
      });
      await flush();

      const arg = mail.sendMail.mock.calls[0][0];
      expect(arg.subject).toContain("Dana Private");
      expect(arg.text).toContain("Type: Private customer");
      expect(arg.text).not.toContain("Company:");
    });
  });

  describe("driver application", () => {
    it("subject + key details (name, contact, city, ZIP)", async () => {
      const { ops, mail } = buildOps();

      ops.notifyNewDriverApplication({
        name: "Chris Driver",
        email: "chris@example.com",
        phone: "+1 408 555 0144",
        city: "Los Angeles",
        zip: "90012",
      });
      await flush();

      const arg = mail.sendMail.mock.calls[0][0];
      expect(arg.subject).toBe(
        "New independent driver application — Chris Driver"
      );
      expect(arg.text).toContain("Name: Chris Driver");
      expect(arg.text).toContain("Contact email: chris@example.com");
      expect(arg.text).toContain("Contact phone: +1 408 555 0144");
      expect(arg.text).toContain("Preferred city: Los Angeles");
      expect(arg.text).toContain("Home ZIP: 90012");
      expect(arg.text).toContain("Applied at:");
    });

    it("drops empty rows instead of printing nulls", async () => {
      const { ops, mail } = buildOps();

      ops.notifyNewDriverApplication({ name: "No Phone Driver" });
      await flush();

      const arg = mail.sendMail.mock.calls[0][0];
      expect(arg.text).not.toContain("Contact phone");
      expect(arg.text).not.toContain("null");
      expect(arg.text).not.toContain("undefined");
    });
  });

  describe("delivery request", () => {
    const LISTED_ROW = {
      deliveryId: "delivery-1",
      status: "LISTED",
      pickupAddress: "100 Pico Blvd, Santa Monica, CA",
      dropoffAddress: "2500 Veterans Ave, Westwood, CA",
      pickupWindowStart: "2026-12-26T17:00:00.000Z",
      dropoffWindowStart: null,
      customerId: "customer-1",
    };

    it("enriches customer/company/contact from the Customer row and carries pickup/drop-off", async () => {
      const { ops, mail, prisma } = buildOps({
        customer: {
          businessName: "Bay Auto Sales",
          contactName: "Mike Dealer",
          contactPhone: "+1 650 555 0199",
          phone: null,
          user: { email: "mike@bayauto.example", fullName: "Mike Dealer" },
        },
      });

      // Same call shape the service hooks use (DB row fields → params).
      await ops.notifyNewDeliveryRequest({
        deliveryId: "delivery-1",
        status: "LISTED",
        pickup: LISTED_ROW.pickupAddress,
        dropoff: LISTED_ROW.dropoffAddress,
        pickupWindowStart: LISTED_ROW.pickupWindowStart,
        dropoffWindowStart: LISTED_ROW.dropoffWindowStart,
        customerId: "customer-1",
      });
      await flush();

      expect(prisma.customer.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "customer-1" } })
      );
      const arg = mail.sendMail.mock.calls[0][0];
      expect(arg.subject).toBe(
        "New delivery request — 100 Pico Blvd, Santa Monica, CA → 2500 Veterans Ave, Westwood, CA"
      );
      expect(arg.text).toContain("Request ID: delivery-1");
      expect(arg.text).toContain("Status: LISTED");
      expect(arg.text).toContain(
        "Pickup address: 100 Pico Blvd, Santa Monica, CA"
      );
      expect(arg.text).toContain(
        "Drop-off address: 2500 Veterans Ave, Westwood, CA"
      );
      expect(arg.text).toContain("Pickup window:");
      expect(arg.text).not.toContain("Drop-off window:"); // null row dropped
      expect(arg.text).toContain("Company: Bay Auto Sales");
      expect(arg.text).toContain("Contact email: mike@bayauto.example");
      expect(arg.text).toContain("Requested at:");
    });

    it("skips enrichment when there is no customerId", async () => {
      const { ops, prisma } = buildOps();

      await ops.notifyNewDeliveryRequest({
        ...LISTED_ROW,
        customerId: null,
      });

      expect(prisma.customer.findUnique).not.toHaveBeenCalled();
    });

    it("enrichment failure never blocks the email", async () => {
      const { ops, mail } = buildOps({
        customerError: new Error("db down"),
      });

      await expect(
        ops.notifyNewDeliveryRequest(LISTED_ROW)
      ).resolves.toBeUndefined();
      await flush();

      expect(mail.sendMail).toHaveBeenCalledTimes(1);
      expect(mail.sendMail.mock.calls[0][0].subject).toContain(
        "New delivery request"
      );
    });
  });

  describe("fire-and-forget contract", () => {
    it("a failing SMTP send never throws out of notify*", async () => {
      const { ops } = buildOps({
        sendMail: jest.fn().mockRejectedValue(new Error("SMTP down")),
      });

      expect(() =>
        ops.notifyNewCustomerSignup({ kind: "private", name: "X" })
      ).not.toThrow();
      expect(() => ops.notifyNewDriverApplication({ name: "Y" })).not.toThrow();
      await expect(
        ops.notifyNewDeliveryRequest(LISTED_ROW_NULL_CUSTOMER())
      ).resolves.toBeUndefined();
      await flush(); // no unhandled rejection
    });

    it("SMTP not configured → skipped cleanly, nothing sent", async () => {
      const { ops, mail } = buildOps({ configured: false });

      ops.notifyNewCustomerSignup({ kind: "business", name: "X" });
      await flush();

      expect(mail.sendMail).not.toHaveBeenCalled();
    });
  });
});

function LISTED_ROW_NULL_CUSTOMER() {
  return {
    deliveryId: "delivery-2",
    status: "LISTED",
    pickupAddress: "A",
    dropoffAddress: "B",
    pickupWindowStart: null,
    dropoffWindowStart: null,
    customerId: null,
  };
}
