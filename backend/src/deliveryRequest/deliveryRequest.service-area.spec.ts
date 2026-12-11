// Focused unit tests for the pickup service-area gate on
// DeliveryRequestService (create + update choke points).
//
// The service is built via Object.create so no constructor wiring is
// needed — only the pieces the gate touches are stubbed on the instance
// (serviceAreaService, prisma). Everything else stays untouched.
import { BadRequestException } from "@nestjs/common";

import { DeliveryRequestService } from "./deliveryRequest.service";

describe("DeliveryRequestService — pickup service-area gate", () => {
  type AreaStub = {
    isPointInArea: jest.Mock;
    isAddressInArea: jest.Mock;
  };

  const buildService = (area: AreaStub) => {
    const service = Object.create(DeliveryRequestService.prototype) as any;
    service.serviceAreaService = area;
    return service;
  };

  const insideArea = (): AreaStub => ({
    isPointInArea: jest.fn().mockResolvedValue(true),
    isAddressInArea: jest.fn().mockResolvedValue(true),
  });

  it("rejects a bookable create whose coordinates resolve outside the area", async () => {
    const area: AreaStub = {
      isPointInArea: jest.fn().mockResolvedValue(false),
      isAddressInArea: jest.fn(),
    };
    const svc = buildService(area);

    await expect(
      svc.enforcePickupServiceArea(
        { pickupAddress: "Somewhere far", pickupLat: 40.7, pickupLng: -74.0, status: "LISTED" },
        null
      )
    ).rejects.toThrow(BadRequestException);

    expect(area.isPointInArea).toHaveBeenCalledWith(40.7, -74.0);
    expect(area.isAddressInArea).not.toHaveBeenCalled();
  });

  it("allows a bookable create inside the area (coordinates path)", async () => {
    const svc = buildService(insideArea());

    await expect(
      svc.enforcePickupServiceArea(
        { pickupAddress: "In-zone address", pickupLat: 34.05, pickupLng: -118.25, status: "QUOTED" },
        null
      )
    ).resolves.toBeUndefined();
  });

  it("skips DRAFT creates without any polygon or geocode call", async () => {
    const area = insideArea();
    const svc = buildService(area);

    await expect(
      svc.enforcePickupServiceArea({ pickupAddress: "unvalidated draft", status: "DRAFT" }, null)
    ).resolves.toBeUndefined();

    expect(area.isPointInArea).not.toHaveBeenCalled();
    expect(area.isAddressInArea).not.toHaveBeenCalled();
  });

  it("skips terminal statuses (history stays editable)", async () => {
    const area = insideArea();
    const svc = buildService(area);

    await expect(
      svc.enforcePickupServiceArea(
        { pickupAddress: "edited history", status: "COMPLETED" },
        null
      )
    ).resolves.toBeUndefined();

    expect(area.isPointInArea).not.toHaveBeenCalled();
    expect(area.isAddressInArea).not.toHaveBeenCalled();
  });

  it("fails open when no evaluator is wired (harness without GeoModule)", async () => {
    const svc = Object.create(DeliveryRequestService.prototype) as any;
    svc.serviceAreaService = undefined;

    await expect(
      svc.enforcePickupServiceArea({ pickupAddress: "x", pickupLat: 1, pickupLng: 1, status: "LISTED" }, null)
    ).resolves.toBeUndefined();
  });

  it("never reuses stored coordinates for a CHANGED address (update path)", async () => {
    const area: AreaStub = {
      isPointInArea: jest.fn().mockResolvedValue(true),
      isAddressInArea: jest.fn().mockResolvedValue(false),
    };
    const svc = buildService(area);

    await expect(
      svc.enforcePickupServiceArea(
        { pickupAddress: "NEW out-of-zone address", status: "LISTED" },
        {
          pickupAddress: "OLD in-zone address",
          pickupLat: 34.05,
          pickupLng: -118.25,
          status: "LISTED",
        }
      )
    ).rejects.toThrow(BadRequestException);

    expect(area.isAddressInArea).toHaveBeenCalledWith("NEW out-of-zone address");
    expect(area.isPointInArea).not.toHaveBeenCalled();
  });

  it("update gate no-ops when the payload touches neither pickup nor a bookable status", async () => {
    const area = insideArea();
    const svc = buildService(area);
    svc.prisma = { deliveryRequest: { findUnique: jest.fn() } };

    await expect(
      svc.enforcePickupServiceAreaOnUpdate({ status: "COMPLETED" }, { id: "d1" })
    ).resolves.toBeUndefined();

    expect(svc.prisma.deliveryRequest.findUnique).not.toHaveBeenCalled();
    expect(area.isPointInArea).not.toHaveBeenCalled();
  });

  it("update gate validates the CURRENT pickup when a draft is published to LISTED", async () => {
    const area: AreaStub = {
      isPointInArea: jest.fn().mockResolvedValue(false),
      isAddressInArea: jest.fn(),
    };
    const svc = buildService(area);
    svc.prisma = {
      deliveryRequest: {
        findUnique: jest.fn().mockResolvedValue({
          pickupAddress: "Draft address",
          pickupLat: 40.7,
          pickupLng: -74.0,
          status: "DRAFT",
        }),
      },
    };

    await expect(
      svc.enforcePickupServiceAreaOnUpdate({ status: "LISTED" }, { id: "d1" })
    ).rejects.toThrow(BadRequestException);

    expect(svc.prisma.deliveryRequest.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "d1" } })
    );
    expect(area.isPointInArea).toHaveBeenCalledWith(40.7, -74.0);
  });

  it("update gate reads the row once even when both address and status change", async () => {
    const area = insideArea();
    const svc = buildService(area);
    svc.prisma = {
      deliveryRequest: {
        findUnique: jest.fn().mockResolvedValue({
          pickupAddress: "Old",
          pickupLat: null,
          pickupLng: null,
          status: "DRAFT",
        }),
      },
    };

    await expect(
      svc.enforcePickupServiceAreaOnUpdate(
        { pickupAddress: "New in-zone address", status: "LISTED" },
        { id: "d1" }
      )
    ).resolves.toBeUndefined();

    expect(svc.prisma.deliveryRequest.findUnique).toHaveBeenCalledTimes(1);
    expect(area.isAddressInArea).toHaveBeenCalledWith("New in-zone address");
  });
});
