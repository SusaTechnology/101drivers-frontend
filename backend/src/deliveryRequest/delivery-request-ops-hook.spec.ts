// Behavioural tests for the ops-notification hooks in
// DeliveryRequestService.createDeliveryRequest — the generic create
// path (admin/legacy) that sits alongside the three orchestrator-backed
// creation flows (dealer direct, draft promotion, individual funnel).
//
// Rules under test:
//  • a live-born create (LISTED etc.) fires ONE notifyNewDeliveryRequest
//    carrying pickup/drop-off/windows/customerId/status
//  • a DRAFT create never notifies (a draft is not a request yet)
//  • a create with no status never notifies (defensive guard)
//  • opsNotifications absent (manual test harnesses) → creation still works
//  • the created row is still returned untouched — notification is
//    additive, never blocking
//
// The service is built via Object.create (same recipe as
// deliveryRequest.service-area.spec.ts) — no constructor wiring needed.
import { DeliveryRequestService } from "./deliveryRequest.service";

const LISTED_ROW = {
  id: "delivery-1",
  status: "LISTED",
  pickupAddress: "100 Pico Blvd, Santa Monica, CA",
  dropoffAddress: "2500 Veterans Ave, Westwood, CA",
  pickupWindowStart: new Date("2026-12-26T17:00:00Z"),
  dropoffWindowStart: null,
  customerId: "customer-1",
};

const buildService = (created: any, opsNotifications?: any) => {
  const service = Object.create(DeliveryRequestService.prototype) as any;
  service.prisma = {
    deliveryRequest: { create: jest.fn().mockResolvedValue(created) },
  };
  service.domain = { findUnique: jest.fn().mockResolvedValue(created) };
  service.policy = { beforeCreate: jest.fn().mockResolvedValue(undefined) };
  service.enforcePickupServiceAreaOnCreate = jest
    .fn()
    .mockResolvedValue(undefined);
  service.normalizeCreateData = jest.fn((data: any) => data);
  service.opsNotifications = opsNotifications;
  return service;
};

describe("DeliveryRequestService — ops notification hook (generic create)", () => {
  it("LISTED-born create fires exactly one ops notification with the key details", async () => {
    const ops = { notifyNewDeliveryRequest: jest.fn() };
    const service = buildService(LISTED_ROW, ops);

    const result = await service.createDeliveryRequest({
      data: { pickupAddress: LISTED_ROW.pickupAddress },
    });

    expect(ops.notifyNewDeliveryRequest).toHaveBeenCalledTimes(1);
    expect(ops.notifyNewDeliveryRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: "delivery-1",
        status: "LISTED",
        pickup: "100 Pico Blvd, Santa Monica, CA",
        dropoff: "2500 Veterans Ave, Westwood, CA",
        pickupWindowStart: LISTED_ROW.pickupWindowStart,
        customerId: "customer-1",
      })
    );
    // The caller's contract is unchanged — the row comes back untouched.
    expect(result).toBe(LISTED_ROW);
    expect(service.domain.findUnique).toHaveBeenCalledWith({
      id: "delivery-1",
    });
  });

  it("DRAFT-born create does NOT notify (a draft is not a request yet)", async () => {
    const ops = { notifyNewDeliveryRequest: jest.fn() };
    const service = buildService({ ...LISTED_ROW, status: "DRAFT" }, ops);

    await service.createDeliveryRequest({ data: {} });

    expect(ops.notifyNewDeliveryRequest).not.toHaveBeenCalled();
  });

  it("create with no status is a defensive no-op (no notification, no crash)", async () => {
    const ops = { notifyNewDeliveryRequest: jest.fn() };
    const service = buildService({ id: "delivery-3" }, ops);

    await service.createDeliveryRequest({ data: {} });

    expect(ops.notifyNewDeliveryRequest).not.toHaveBeenCalled();
  });

  it("works without opsNotifications (manual test harnesses / optional DI)", async () => {
    const service = buildService(LISTED_ROW, undefined);

    const result = await service.createDeliveryRequest({ data: {} });

    expect(result).toBe(LISTED_ROW);
  });

  it("status comparison is case-insensitive (draft/DRAFT both skip)", async () => {
    const ops = { notifyNewDeliveryRequest: jest.fn() };
    const service = buildService({ ...LISTED_ROW, status: "draft" }, ops);

    await service.createDeliveryRequest({ data: {} });

    expect(ops.notifyNewDeliveryRequest).not.toHaveBeenCalled();
  });
});
