// Unit tests for the WhatsApp channel client (Meta Business Cloud API).
// Contract: correct Graph payload; ANY failure (Meta rejection, network
// down, timeout) resolves instead of throwing; unconfigured = no HTTP.
import { ConfigService } from "@nestjs/config";

import { WhatsAppService } from "./whatsapp.service";

const buildService = (env: Record<string, string> = {}) =>
  new WhatsAppService({
    get: (key: string) => env[key],
  } as unknown as ConfigService);

const okResponse = {
  ok: true,
  status: 200,
  statusText: "OK",
  json: async () => ({ messaging_product: "whatsapp", messages: [{}] }),
};

describe("WhatsAppService", () => {
  afterEach(() => jest.restoreAllMocks());

  it("is configured only with token AND phone-number-id", () => {
    expect(buildService().isConfigured).toBe(false);
    expect(
      buildService({ WHATSAPP_TOKEN: "tok" }).isConfigured
    ).toBe(false);
    expect(
      buildService({ WHATSAPP_PHONE_NUMBER_ID: "pnid" }).isConfigured
    ).toBe(false);
    expect(
      buildService({ WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_NUMBER_ID: "pnid" })
        .isConfigured
    ).toBe(true);
  });

  it("sends the exact Meta Cloud API payload (URL, Bearer auth, to, text body)", async () => {
    const fetchSpy = jest
      .spyOn(global, "fetch")
      .mockResolvedValue(okResponse as any);
    const wa = buildService({
      WHATSAPP_TOKEN: "tok",
      WHATSAPP_PHONE_NUMBER_ID: "pnid-1",
      WHATSAPP_API_VERSION: "v22.0",
    });

    await expect(
      wa.sendText("+14243132168", "New customer signup")
    ).resolves.toBeUndefined();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, any];
    expect(url).toBe("https://graph.facebook.com/v22.0/pnid-1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+14243132168",
      type: "text",
      text: { preview_url: false, body: "New customer signup" },
    });
  });

  it("a Meta rejection (131047 re-engagement window) resolves, never throws", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({
        error: { code: 131047, message: "Re-engagement message" },
      }),
    } as any);

    const wa = buildService({
      WHATSAPP_TOKEN: "tok",
      WHATSAPP_PHONE_NUMBER_ID: "pnid",
    });
    await expect(
      wa.sendText("+14243132168", "body")
    ).resolves.toBeUndefined();
  });

  it("a network failure resolves, never throws", async () => {
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new Error("ECONNREFUSED"));

    const wa = buildService({
      WHATSAPP_TOKEN: "tok",
      WHATSAPP_PHONE_NUMBER_ID: "pnid",
    });
    await expect(wa.sendText("+14243132168", "body")).resolves.toBeUndefined();
  });

  it("unconfigured → no HTTP call, resolves quietly", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    const wa = buildService();

    await expect(wa.sendText("+14243132168", "body")).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
