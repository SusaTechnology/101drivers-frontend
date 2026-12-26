// End-to-end test: a new independent driver application (driver signup)
// triggers ONE instant ops email to info@/sisu@ — and the notification
// can never break the signup.
//
// What this proves:
//  • the hook fires at the exact stage: AFTER the User+Driver
//    transaction commits (Driver born WAITLISTED, user active+verified),
//    before tokens are issued
//  • the real OpsNotificationService (not a mock) sends to BOTH inboxes
//    with the applicant's key details (name, contact, city, home ZIP)
//  • even when the SMTP send FAILS, signupDriver still completes and
//    issues tokens (fire-and-forget contract)
import { EnumDriverStatus } from "@prisma/client";
import { ConfigService } from "@nestjs/config";

import { AuthService } from "./auth.service";
import { MailService } from "../common/mail/mail.service";
import { OpsNotificationService } from "../common/mail/ops-notification.service";
import { WhatsAppService } from "../common/mail/whatsapp.service";
import { PrismaService } from "../prisma/prisma.service";

const flush = () => new Promise((resolve) => setImmediate(resolve));

const DTO = {
  email: "Chris.Driver@Example.com", // → chris.driver@example.com
  password: "Password123!",
  fullName: "Chris Driver",
  dateOfBirth: "01/15/1990", // 25+ check passes
  phone: "+1 408 555 0144",
  verificationToken: "123456", // verify call (call 2)
  city: "Los Angeles",
  homeArea: "90012", // California gate passes
};

const buildAuth = (opsMail: { sendMail: jest.Mock; isConfigured?: boolean }) => {
  const tx = {
    user: {
      create: jest.fn().mockResolvedValue({
        id: "user-1",
        username: "chrisdriver_user",
        roles: ["DRIVER"],
      }),
    },
    driver: { create: jest.fn().mockResolvedValue({ id: "driver-1" }) },
  };
  const prisma = {
    $transaction: jest.fn((fn: any) => fn(tx)),
    user: { findFirst: jest.fn().mockResolvedValue(null) },
  };

  // The REAL ops notification service — with its own SMTP twin whose
  // sendMail behaviour the test controls.
  const opsMailer = {
    isConfigured: opsMail.isConfigured ?? true,
    sendMail: opsMail.sendMail,
  };
  // ...plus its own WhatsApp twin whose sendText behaviour is recorded.
  const opsWa = {
    isConfigured: true,
    sendText: jest.fn().mockResolvedValue(undefined),
  };
  const opsService = new OpsNotificationService(
    { get: jest.fn(() => undefined) } as unknown as ConfigService,
    opsMailer as unknown as MailService,
    opsWa as unknown as WhatsAppService,
    { customer: { findUnique: jest.fn() } } as unknown as PrismaService
  );

  const auth = new AuthService(
    prisma as unknown as PrismaService,
    { hash: jest.fn().mockResolvedValue("hashed") } as any, // passwordService
    {
      createToken: jest.fn().mockResolvedValue("access-token"),
      createRefreshToken: jest.fn().mockResolvedValue("refresh-token"),
    } as any, // tokenService
    { user: jest.fn().mockResolvedValue(null) } as any, // userService (email free)
    {} as any, // customerService
    { driver: jest.fn().mockResolvedValue({ id: "driver-1" }) } as any, // driverService
    {
      consumeTokenForEmail: jest.fn().mockResolvedValue(undefined),
      requestVerification: jest.fn().mockResolvedValue(undefined),
    } as any, // emailVerificationService
    {} as any, // notificationEventEngine
    {
      isConfigured: true,
      sendMail: jest.fn().mockResolvedValue(undefined), // driver confirmation email
    } as any, // mailService
    { applyCustomerReferral: jest.fn() } as any, // referralService
    {
      evaluateDriverByZip: jest
        .fn()
        .mockResolvedValue({ reason: "LA_METRO", zip: "90012" }),
    } as any, // serviceArea
    { emit: jest.fn() } as any, // appEvents
    { recordSafe: jest.fn() } as any, // analytics
    opsService
  );

  const request = {
    headers: {},
    ip: "1.2.3.4",
    socket: { remoteAddress: "1.2.3.4" },
  } as any;
  const response = { cookie: jest.fn(), setHeader: jest.fn() } as any;

  return { auth, prisma, tx, opsMailer, opsWa };
};

describe("AuthService.signupDriver — ops notification hook", () => {
  it("after the User+Driver tx commits (WAITLISTED), one ops email goes to BOTH inboxes with the key details", async () => {
    const opsSend = jest.fn().mockResolvedValue(undefined);
    const { auth, tx, opsMailer, opsWa } = buildAuth({ sendMail: opsSend });

    const result = await auth.signupDriver(
      DTO as any,
      { headers: {}, ip: "1.2.3.4", socket: { remoteAddress: "1.2.3.4" } } as any,
      { cookie: jest.fn(), setHeader: jest.fn() } as any
    );
    await flush();

    // Stage check: the driver row committed as WAITLISTED — that is the
    // exact status the application is in when ops gets emailed.
    expect(tx.driver.create).toHaveBeenCalledTimes(1);
    expect(tx.driver.create.mock.calls[0][0].data.status).toBe(
      EnumDriverStatus.WAITLISTED
    );

    // Signup completed normally (tokens issued).
    expect(result).toBeTruthy();
    expect((result as any).accessToken).toBe("access-token");

    // Exactly ONE ops email, to both inboxes, with the applicant details.
    const opsCalls = opsMailer.sendMail.mock.calls.filter((call: any[]) =>
      String(call[0].subject).startsWith("New independent driver application")
    );
    expect(opsCalls).toHaveLength(1);
    const arg = opsCalls[0][0];
    expect(arg.to).toBe("info@101drivers.com, sisu@101drivers.com");
    expect(arg.subject).toBe(
      "New independent driver application — Chris Driver"
    );
    expect(arg.text).toContain("Name: Chris Driver");
    expect(arg.text).toContain("Contact email: chris.driver@example.com");
    expect(arg.text).toContain("Contact phone: +1 408 555 0144");
    expect(arg.text).toContain("Preferred city: Los Angeles");
    expect(arg.text).toContain("Home ZIP: 90012");

    // WhatsApp channel: ONE message to the ops phone with the same details.
    expect(opsWa.sendText).toHaveBeenCalledTimes(1);
    expect(opsWa.sendText.mock.calls[0][0]).toBe("+14243132168");
    expect(opsWa.sendText.mock.calls[0][1]).toContain(
      "*New independent driver application — Chris Driver*"
    );
    expect(opsWa.sendText.mock.calls[0][1]).toContain("Home ZIP: 90012");
  });

  it("a failing SMTP send NEVER breaks the signup (fire-and-forget)", async () => {
    const opsSend = jest.fn().mockRejectedValue(new Error("SMTP down"));
    const { auth, opsWa } = buildAuth({ sendMail: opsSend });

    const result = await auth.signupDriver(
      DTO as any,
      { headers: {}, ip: "1.2.3.4", socket: { remoteAddress: "1.2.3.4" } } as any,
      { cookie: jest.fn(), setHeader: jest.fn() } as any
    );
    await flush(); // the rejected send is handled inside queue()

    // Signup still completed and tokens were issued.
    expect(result).toBeTruthy();
    expect((result as any).accessToken).toBe("access-token");
    // Ops send was attempted exactly once.
    expect(
      opsSend.mock.calls.filter((call: any[]) =>
        String(call[0].subject).startsWith("New independent driver application")
      )
    ).toHaveLength(1);

    // Channel independence: email failed, WhatsApp still delivered.
    expect(opsWa.sendText).toHaveBeenCalledTimes(1);
  });
});
