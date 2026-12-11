import { Body, Controller, Get, Post } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsNumber } from "class-validator";

import {
  PolygonDto,
  ServiceAreaService,
} from "./service-area.service";

/**
 * PUBLIC service-area endpoints — no auth. The landing page (and any
 * future public surface) needs the CURRENT admin-drawn ring to pre-check
 * pickup addresses while the visitor types, and to draw the zone. Reads
 * only; the polygon itself stays editable exclusively through the admin
 * controller. The same evaluator answers quote/booking server-side, so
 * the client answer can never widen what is actually bookable.
 */
export class CheckPointBody {
  @Type(() => Number)
  @IsNumber()
  lat!: number;

  @Type(() => Number)
  @IsNumber()
  lng!: number;
}

@ApiTags("public service area")
@Controller("public/service-area")
export class ServiceAreaPublicController {
  constructor(private readonly serviceArea: ServiceAreaService) {}

  /** The active polygon (name + ordered [lat, lng] ring) for map drawing. */
  @Get()
  @ApiOkResponse({ description: "Current service-area polygon" })
  async getPolygon(): Promise<PolygonDto> {
    return this.serviceArea.getPolygon();
  }

  /**
   * Evaluate one point against the CURRENT admin-drawn area. The landing
   * page sends the lat/lng it already got from Google Places, so no
   * server-side geocoding is needed. Fail-open semantics live in
   * ServiceAreaService.isPointInArea (infra failure answers true so the
   * visitor form is never bricked; booking re-checks server-side).
   */
  @Post("check")
  @ApiOkResponse({ description: "Whether the point is inside the service area" })
  async checkPoint(
    @Body() body: CheckPointBody
  ): Promise<{ inArea: boolean; polygon: PolygonDto }> {
    return this.serviceArea.checkPointInArea(body.lat, body.lng);
  }
}

