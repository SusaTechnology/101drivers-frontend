import * as common from "@nestjs/common";
import * as swagger from "@nestjs/swagger";
import * as nestAccessControl from "nest-access-control";
import { AppSettingService } from "./appSetting.service";
import { AppSettingControllerBase } from "./base/appSetting.controller.base";
import { isRecordNotFoundError } from "../prisma.util";
import * as errors from "../errors";
import { Request } from "express";
import { plainToClass } from "class-transformer";
import { ApiNestedQuery } from "../decorators/api-nested-query.decorator";
import * as defaultAuthGuard from "../auth/defaultAuth.guard";
import { AdminGuard } from "../auth/adminAuth.guard";
import { AclValidateRequestInterceptor } from "../interceptors/aclValidateRequest.interceptor";
import { AclFilterResponseInterceptor } from "../interceptors/aclFilterResponse.interceptor";
import { AppSettingCreateInput } from "./base/AppSettingCreateInput";
import { AppSetting } from "./base/AppSetting";
import { AppSettingFindManyArgs } from "./base/AppSettingFindManyArgs";
import { AppSettingWhereUniqueInput } from "./base/AppSettingWhereUniqueInput";
import { AppSettingUpdateInput } from "./base/AppSettingUpdateInput";
import {
  LandingPageSettingsResponseDto,
  UpdateLandingPageSettingsBody,
  DeliverySettingsResponseDto,
  UpdateDeliverySettingsBody,
  ReferralProgramSettingsResponseDto,
  UpdateReferralProgramSettingsBody,
  WhatsappSupportSettingsResponseDto,
  UpdateWhatsappSupportSettingsBody,
  PayoutSettingsResponseDto,
  UpdatePayoutSettingsBody,
  QuoteUsageLimitsResponseDto,
  UpdateQuoteUsageLimitsBody,
  DriverFeedSuggestionSettingsResponseDto,
  UpdateDriverFeedSuggestionSettingsBody,
} from "./dto/appSetting.dto";

@swagger.ApiTags("appSettings")
@common.Controller("appSettings")
export class AppSettingController extends AppSettingControllerBase {
  constructor(
    protected readonly service: AppSettingService,
    @nestAccessControl.InjectRolesBuilder()
    protected readonly rolesBuilder: nestAccessControl.RolesBuilder
  ) {
    super(service, rolesBuilder);
  }

  @common.Get("landing-page")
  @swagger.ApiOkResponse({ type: LandingPageSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getLandingPageSettings(): Promise<LandingPageSettingsResponseDto> {
    return this.service.getLandingPageSettings();
  }

  @common.Patch("landing-page")
  @swagger.ApiOkResponse({ type: LandingPageSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateLandingPageSettings(
    @common.Body() body: UpdateLandingPageSettingsBody
  ): Promise<LandingPageSettingsResponseDto> {
    return this.service.updateLandingPageSettings(body);
  }

  @common.Get("delivery")
  @swagger.ApiOkResponse({ type: DeliverySettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getDeliverySettings(): Promise<DeliverySettingsResponseDto> {
    return this.service.getDeliverySettings();
  }

  @common.Patch("delivery")
  @swagger.ApiOkResponse({ type: DeliverySettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateDeliverySettings(
    @common.Body() body: UpdateDeliverySettingsBody
  ): Promise<DeliverySettingsResponseDto> {
    return this.service.updateDeliverySettings(body);
  }

  // ============================================================
  // PAYOUT SETTINGS (admin-only)
  // ============================================================
  // Driver payout cadence: weekly sweep schedule + minimum, the
  // pay-and-forget completion transfer flag, and the manual cash-out
  // flag. See payout-settings.ts for the design contract. Invalid or
  // hand-edited values fall back to defaults on read (normalize).
  @common.Get("payout")
  @swagger.ApiOkResponse({ type: PayoutSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getPayoutSettings(): Promise<PayoutSettingsResponseDto> {
    return this.service.getPayoutSettings();
  }

  @common.Patch("payout")
  @swagger.ApiOkResponse({ type: PayoutSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updatePayoutSettings(
    @common.Body() body: UpdatePayoutSettingsBody
  ): Promise<PayoutSettingsResponseDto> {
    return this.service.updatePayoutSettings(body);
  }

  // ============================================================
  // REFERRAL PROGRAM SETTINGS (admin-only)
  // ============================================================
  @common.Get("referral-program")
  @swagger.ApiOkResponse({ type: ReferralProgramSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getReferralProgramSettings(): Promise<ReferralProgramSettingsResponseDto> {
    return this.service.getReferralProgramSettings();
  }

  @common.Patch("referral-program")
  @swagger.ApiOkResponse({ type: ReferralProgramSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateReferralProgramSettings(
    @common.Body() body: UpdateReferralProgramSettingsBody
  ): Promise<ReferralProgramSettingsResponseDto> {
    return this.service.updateReferralProgramSettings(body);
  }

  /**
   * PATCH /api/appSettings/referral-program/active
   * Toggle just the `isActive` flag — separate endpoint so the admin
   * can pause/resume the program WITHOUT having to fill in all the
   * other config fields (which the full update endpoint validates).
   *
   * Body: { isActive: boolean }
   *
   * Used by the dedicated "Activate" / "Deactivate" button on the
   * admin UI. Does NOT run cross-field validation.
   */
  @common.Patch("referral-program/active")
  @swagger.ApiOkResponse({ type: ReferralProgramSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async setReferralProgramActive(
    @common.Body() body: { isActive: boolean }
  ): Promise<ReferralProgramSettingsResponseDto> {
    return this.service.setReferralProgramActive(body.isActive);
  }

  // ============================================================
  // WHATSAPP SUPPORT LINK (admin-only update, public read exists on
  // AppSettingPublicController — the link is shown to logged-out
  // visitors, so reading it needs no auth; rotating it is admin-only)
  // ============================================================
  @common.Get("whatsapp-support")
  @swagger.ApiOkResponse({ type: WhatsappSupportSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getWhatsappSupportSettings(): Promise<WhatsappSupportSettingsResponseDto> {
    return this.service.getWhatsappSupportSettings();
  }

  @common.Patch("whatsapp-support")
  @swagger.ApiOkResponse({ type: WhatsappSupportSettingsResponseDto })
  @common.UseGuards(AdminGuard)
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateWhatsappSupportSettings(
    @common.Body() body: UpdateWhatsappSupportSettingsBody
  ): Promise<WhatsappSupportSettingsResponseDto> {
    // AdminGuard enforces the ADMIN role on top of the ACL grant —
    // rotating the support link must never be reachable by other roles
    // (AppSetting update:any is granted broadly by the generated ACL).
    return this.service.updateWhatsappSupportSettings(body);
  }

  // ============================================================
  // DRIVER FEED SUGGESTION (admin-only). The suggested "Show me jobs
  // that pay at least $___" placeholder on the driver Preferences
  // screen (AB5). Placeholder only — never auto-applied to drivers.
  // ============================================================
  @common.Get("driver-feed-suggestion")
  @swagger.ApiOkResponse({ type: DriverFeedSuggestionSettingsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getDriverFeedSuggestionSettings(): Promise<DriverFeedSuggestionSettingsResponseDto> {
    return this.service.getDriverFeedSuggestionSettings();
  }

  @common.Put("driver-feed-suggestion")
  @swagger.ApiOkResponse({ type: DriverFeedSuggestionSettingsResponseDto })
  @common.UseGuards(AdminGuard)
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateDriverFeedSuggestionSettings(
    @common.Body() body: UpdateDriverFeedSuggestionSettingsBody
  ): Promise<DriverFeedSuggestionSettingsResponseDto> {
    return this.service.updateDriverFeedSuggestionSettings(body);
  }

  // ============================================================
  // QUOTE USAGE LIMITS (admin-only). The single live source for the
  // daily quote-calculation budget — see quote-usage-limits.ts for
  // the field semantics. Changes apply on the NEXT request; a limit
  // of 0 blocks that class entirely (handy for testing the blocked
  // UX) and enabled:false is the instant kill switch.
  // ============================================================
  @common.Get("quote-usage-limits")
  @swagger.ApiOkResponse({ type: QuoteUsageLimitsResponseDto })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  async getQuoteUsageLimits(): Promise<QuoteUsageLimitsResponseDto> {
    return this.service.getQuoteUsageLimits();
  }

  @common.Patch("quote-usage-limits")
  @swagger.ApiOkResponse({ type: QuoteUsageLimitsResponseDto })
  @common.UseGuards(AdminGuard)
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  async updateQuoteUsageLimits(
    @common.Body() body: UpdateQuoteUsageLimitsBody
  ): Promise<QuoteUsageLimitsResponseDto> {
    // AdminGuard enforces the ADMIN role on top of the ACL grant —
    // moving the money damper must be an admin-only operation.
    return this.service.updateQuoteUsageLimits(body);
  }

 @common.UseInterceptors(AclValidateRequestInterceptor)
  @common.Post()
  @swagger.ApiCreatedResponse({ type: AppSetting })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "create",
    possession: "any",
  })
  @swagger.ApiForbiddenResponse({
    type: errors.ForbiddenException,
  })
  async createAppSetting(
    @common.Body() data: AppSettingCreateInput
  ): Promise<AppSetting> {
    return await this.service.createAppSetting({
      data: data,
      select: {
        createdAt: true,
        id: true,
        key: true,
        updatedAt: true,
        value: true,
      },
    });
  }

  @common.UseInterceptors(AclFilterResponseInterceptor)
  @common.Get()
  @swagger.ApiOkResponse({ type: [AppSetting] })
  @ApiNestedQuery(AppSettingFindManyArgs)
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "any",
  })
  @swagger.ApiForbiddenResponse({
    type: errors.ForbiddenException,
  })
  async appSettings(@common.Req() request: Request): Promise<AppSetting[]> {
    const args = plainToClass(AppSettingFindManyArgs, request.query);
    return this.service.appSettings({
      ...args,
      select: {
        createdAt: true,
        id: true,
        key: true,
        updatedAt: true,
        value: true,
      },
    });
  }

  @common.UseInterceptors(AclFilterResponseInterceptor)
  @common.Get("/:id")
  @swagger.ApiOkResponse({ type: AppSetting })
  @swagger.ApiNotFoundResponse({ type: errors.NotFoundException })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "read",
    possession: "own",
  })
  @swagger.ApiForbiddenResponse({
    type: errors.ForbiddenException,
  })
  async appSetting(
    @common.Param() params: AppSettingWhereUniqueInput
  ): Promise<AppSetting | null> {
    const result = await this.service.appSetting({
      where: params,
      select: {
        createdAt: true,
        id: true,
        key: true,
        updatedAt: true,
        value: true,
      },
    });
    if (result === null) {
      throw new errors.NotFoundException(
        `No resource was found for ${JSON.stringify(params)}`
      );
    }
    return result;
  }

  @common.UseInterceptors(AclValidateRequestInterceptor)
  @common.Patch("/:id")
  @swagger.ApiOkResponse({ type: AppSetting })
  @swagger.ApiNotFoundResponse({ type: errors.NotFoundException })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "update",
    possession: "any",
  })
  @swagger.ApiForbiddenResponse({
    type: errors.ForbiddenException,
  })
  async updateAppSetting(
    @common.Param() params: AppSettingWhereUniqueInput,
    @common.Body() data: AppSettingUpdateInput
  ): Promise<AppSetting | null> {
    try {
      return await this.service.updateAppSetting({
        where: params,
        data: data,
        select: {
          createdAt: true,
          id: true,
          key: true,
          updatedAt: true,
          value: true,
        },
      });
    } catch (error) {
      if (isRecordNotFoundError(error)) {
        throw new errors.NotFoundException(
          `No resource was found for ${JSON.stringify(params)}`
        );
      }
      throw error;
    }
  }

  @common.Delete("/:id")
  @swagger.ApiOkResponse({ type: AppSetting })
  @swagger.ApiNotFoundResponse({ type: errors.NotFoundException })
  @nestAccessControl.UseRoles({
    resource: "AppSetting",
    action: "delete",
    possession: "any",
  })
  @swagger.ApiForbiddenResponse({
    type: errors.ForbiddenException,
  })
  async deleteAppSetting(
    @common.Param() params: AppSettingWhereUniqueInput
  ): Promise<AppSetting | null> {
    try {
      return await this.service.deleteAppSetting({
        where: params,
        select: {
          createdAt: true,
          id: true,
          key: true,
          updatedAt: true,
          value: true,
        },
      });
    } catch (error) {
      if (isRecordNotFoundError(error)) {
        throw new errors.NotFoundException(
          `No resource was found for ${JSON.stringify(params)}`
        );
      }
      throw error;
    }
  }
}
