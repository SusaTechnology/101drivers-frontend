// Focused unit tests for the pickup service-area gate on
// DeliveryRequestService (create + update choke points).
//
// Product rules under test:
//  • CREATE: fires only when born live (QUOTED/LISTED/BOOKED/ACTIVE);
//    DRAFT / EXPIRED / finished creates skip.
//  • UPDATE: fires when a DRAFT is published to a live status, when an
//    EXPIRED delivery is reactivated, or when the pickup address/coords
//    actually change on a non-finished delivery.
//  • UPDATE: NEVER fires for LISTED → BOOKED (driver books) or any
//    status change after booking; QUOTED → LISTED stays silent (the
//    quote was the gate); finished history stays editable; unchanged
//    pickup values echoed by forms never re-check.
//
// The service is built via Object.create so no constructor wiring is
// needed — only the pieces the gate touches are stubbed on the instance
// (serviceAreaService, prisma).
import { BadRequestException } from "@nestjs/common";

import { DeliveryRequestService } from "./deliveryRequest.service";

describe("DeliveryRequestService — pickup service-area gate", () => {
  type AreaStub = {
    isPointInArea: jest.Mock;
    isAddressInArea: jest.Mock;
  };

  const buildService = (area?: AreaStub) => {
    const service = Object.create(DeliveryRequestService.prototype) as any;
    service.serviceAreaService = area;
    return service;
  };

  const insideArea = (): AreaStub => ({
    isPointInArea: jest.fn().mockResolvedValue(true),
    isAddressInArea: jest.fn().mockResolvedValue(true),
  });

  describe("CREATE", () => {
    it("rejects a live-born create whose coordinates fall outside the area", async () => {
      const area: AreaStub = {
        isPointInArea: jest.fn().mockResolvedValue(false),
        isAddressInArea: jest.fn(),
      };

      await expect(
        buildService(area).enforcePickupServiceAreaOnCreate({
          pickupAddress: "Somewhere far",
          pickupLat: 40.7,
          pickupLng: -74.0,
          status: "LISTED",
        })
      ).rejects.toThrow(BadRequestException);

      expect(area.isPointInArea).toHaveBeenCalledWith(40.7, -74.0);
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("allows a live-born create inside the area", async () => {
      await expect(
        buildService(insideArea()).enforcePickupServiceAreaOnCreate({
          pickupAddress: "In-zone address",
          pickupLat: 34.05,
          pickupLng: -118.25,
          status: "QUOTED",
        })
      ).resolves.toBeUndefined();
    });

    it("geocodes by address when a live-born create has no coordinates", async () => {
      const area: AreaStub = {
        isPointInArea: jest.fn(),
        isAddressInArea: jest.fn().mockResolvedValue(false),
      };

      await expect(
        buildService(area).enforcePickupServiceAreaOnCreate({
          pickupAddress: "out of zone street",
          status: "LISTED",
        })
      ).rejects.toThrow(BadRequestException);

      expect(area.isAddressInArea).toHaveBeenCalledWith("out of zone street");
      expect(area.isPointInArea).not.toHaveBeenCalled();
    });

    it("skips DRAFT creates — the publish transition is the moment of truth", async () => {
      const area = insideArea();

      await expect(
        buildService(area).enforcePickupServiceAreaOnCreate({
          pickupAddress: "real address",
          status: "DRAFT",
        })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("skips EXPIRED creates and finished-status creates (backfill/imports)", async () => {
      const area = insideArea();
      const svc = buildService(area);

      await expect(
        svc.enforcePickupServiceAreaOnCreate({ pickupAddress: "x", status: "EXPIRED" })
      ).resolves.toBeUndefined();
      await expect(
        svc.enforcePickupServiceAreaOnCreate({ pickupAddress: "x", status: "COMPLETED" })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("skips creates with no pickup information at all (quote-acceptance placeholder)", async () => {
      const area = insideArea();

      await expect(
        buildService(area).enforcePickupServiceAreaOnCreate({
          pickupAddress: "",
          pickupLat: null,
          pickupLng: null,
          status: "LISTED",
        })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("fails open when no evaluator is wired (harness without GeoModule)", async () => {
      await expect(
        buildService(undefined).enforcePickupServiceAreaOnCreate({
          pickupAddress: "x",
          pickupLat: 1,
          pickupLng: 1,
          status: "LISTED",
        })
      ).resolves.toBeUndefined();
    });
  });

  describe("UPDATE — status transitions", () => {
    const findCurrent = (current: any) => ({
      deliveryRequest: { findUnique: jest.fn().mockResolvedValue(current) },
    });

    it("does NOT check when a driver books (LISTED → BOOKED)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "A", pickupLat: 33.9, pickupLng: -118.4, status: "LISTED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "BOOKED" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("does NOT check any after-booking status change (BOOKED → ACTIVE)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "A", pickupLat: 33.9, pickupLng: -118.4, status: "BOOKED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "ACTIVE" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("does not even fetch when the target status is not live (LISTED → CANCELLED, expiry sweeps)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({ pickupAddress: "A", status: "LISTED" });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "CANCELLED" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(svc.prisma.deliveryRequest.findUnique).not.toHaveBeenCalled();
    });

    it("checks when a DRAFT is published to LISTED", async () => {
      const area: AreaStub = {
        isPointInArea: jest.fn().mockResolvedValue(false),
        isAddressInArea: jest.fn(),
      };
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "Draft addr", pickupLat: 40.7, pickupLng: -74.0, status: "DRAFT",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "LISTED" }, { id: "d1" })
      ).rejects.toThrow(BadRequestException);

      expect(area.isPointInArea).toHaveBeenCalledWith(40.7, -74.0);
    });

    it("checks when an EXPIRED delivery is reactivated", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "Old listing", pickupLat: 34.05, pickupLng: -118.25, status: "EXPIRED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "LISTED" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).toHaveBeenCalledWith(34.05, -118.25);
    });

    it("does NOT re-check QUOTED → LISTED (the quote itself was the gate)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "A", pickupLat: 33.9, pickupLng: -118.4, status: "QUOTED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "LISTED" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });
  });

  describe("UPDATE — pickup location edits", () => {
    const findCurrent = (current: any) => ({
      deliveryRequest: { findUnique: jest.fn().mockResolvedValue(current) },
    });

    it("checks when the pickup ADDRESS actually changes on a live delivery (stale coords ignored)", async () => {
      const area: AreaStub = {
        isPointInArea: jest.fn().mockResolvedValue(true),
        isAddressInArea: jest.fn().mockResolvedValue(false),
      };
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "OLD in-zone", pickupLat: 34.05, pickupLng: -118.25, status: "LISTED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate(
          { pickupAddress: "NEW out-of-zone", status: "LISTED" },
          { id: "d1" }
        )
      ).rejects.toThrow(BadRequestException);

      expect(area.isAddressInArea).toHaveBeenCalledWith("NEW out-of-zone");
      expect(area.isPointInArea).not.toHaveBeenCalled();
    });

    it("does NOT re-check when the payload echoes the SAME address (unrelated edits survive a polygon shrink)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "SAME", pickupLat: 40.7, pickupLng: -74.0, status: "LISTED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate(
          { pickupAddress: "SAME", status: "LISTED" },
          { id: "d1" }
        )
      ).resolves.toBeUndefined();

      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("checks when the pickup COORDINATES change", async () => {
      const area: AreaStub = {
        isPointInArea: jest.fn().mockResolvedValue(false),
        isAddressInArea: jest.fn(),
      };
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "A", pickupLat: 34.05, pickupLng: -118.25, status: "LISTED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate(
          { pickupLat: 40.7, pickupLng: -74.0, status: "LISTED" },
          { id: "d1" }
        )
      ).rejects.toThrow(BadRequestException);

      expect(area.isPointInArea).toHaveBeenCalledWith(40.7, -74.0);
    });

    it("finished history stays editable (address edit on COMPLETED never re-checks)", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({
        pickupAddress: "OLD", pickupLat: 34.05, pickupLng: -118.25, status: "COMPLETED",
      });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ pickupAddress: "NEW" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(svc.prisma.deliveryRequest.findUnique).toHaveBeenCalledTimes(1);
      expect(area.isPointInArea).not.toHaveBeenCalled();
      expect(area.isAddressInArea).not.toHaveBeenCalled();
    });

    it("no-ops when the payload touches neither pickup nor a live status", async () => {
      const area = insideArea();
      const svc = buildService(area);
      svc.prisma = findCurrent({ pickupAddress: "A", status: "LISTED" });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate({ status: "DISPUTED" }, { id: "d1" })
      ).resolves.toBeUndefined();

      expect(svc.prisma.deliveryRequest.findUnique).not.toHaveBeenCalled();
    });

    it("fails open when no evaluator is wired (update path)", async () => {
      const svc = buildService(undefined);
      svc.prisma = findCurrent({ pickupAddress: "A", status: "LISTED" });

      await expect(
        svc.enforcePickupServiceAreaOnUpdate(
          { pickupAddress: "NEW", status: "LISTED" },
          { id: "d1" }
        )
      ).resolves.toBeUndefined();

      expect(svc.prisma.deliveryRequest.findUnique).not.toHaveBeenCalled();
    });
  });
});
