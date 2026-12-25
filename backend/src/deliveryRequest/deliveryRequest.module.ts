import { Module, forwardRef } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { DeliveryRequestModuleBase } from "./base/deliveryRequest.module.base";
import { DeliveryRequestService } from "./deliveryRequest.service";
import { DeliveryRequestController } from "./deliveryRequest.controller";
import { DeliveryRequestResolver } from "./deliveryRequest.resolver";
import { DeliveryRequestPolicyService } from "src/domain/deliveryRequest/deliveryRequestPolicy.service";
import { DeliveryRequestDomain } from "src/domain/deliveryRequest/deliveryRequest.domain";
import { DeliveryLogisticsModule } from "../delivery-logistics/delivery-logistics.module";
import { GatewayModule } from "../gateways/gateway.module";
import { DeliveryCancellationEngine } from "src/domain/deliveryRequest/deliveryCancellation.engine";
import { AdminDeliveryEngine } from "src/domain/deliveryRequest/adminDelivery.engine";
import { PaymentPayoutEngine } from "src/domain/deliveryRequest/paymentPayout.engine";
import { DeliveryPricingEditEngine } from "src/domain/deliveryRequest/deliveryPricingEdit.engine";
import { DeliveryRequestPublicController } from "./deliveryRequest.public.controller";
import { SchedulingPolicyEngineModule } from "../domain/schedulingPolicy/schedulingPolicy.module";
import { QuoteUsageLimitService } from "./quote-usage-limit.service";
import { AnalyticsModule } from "../analytics/analytics.module";
import { AppSettingModule } from "../appSetting/appSetting.module";
// MailModule supplies OpsNotificationService — the instant
// info@/sisu@ email on every new delivery request (plus MailService,
// which the base module's emails already use).
import { MailModule } from "src/common/mail/mail.module";
// GeoModule supplies ServiceAreaService — the ONE admin-drawn polygon
// evaluator, used by the pickup gate on create/update. GeoModule imports
// nothing app-specific (by design), so no dependency cycle is possible.
import { GeoModule } from "../geo/geo.module";

@Module({
  imports: [
    DeliveryRequestModuleBase,
    // Product analytics (Task 72) — leaf module; DeliveryRequestService
    // records DELIVERY_CREATED via AnalyticsService.recordSafe().
    AnalyticsModule,
    MailModule,
    GeoModule,
    forwardRef(() => AuthModule),
    DeliveryLogisticsModule,
    forwardRef(() => GatewayModule),
    SchedulingPolicyEngineModule,
    AppSettingModule,
  ],
  controllers: [DeliveryRequestController, DeliveryRequestPublicController],
  providers: [
    DeliveryRequestService,
    DeliveryRequestResolver,
    DeliveryRequestDomain,
    DeliveryRequestPolicyService,
    DeliveryCancellationEngine,
    AdminDeliveryEngine,
    PaymentPayoutEngine,
    DeliveryPricingEditEngine,
    QuoteUsageLimitService,
  ],
  exports: [DeliveryRequestService, DeliveryPricingEditEngine],
})
export class DeliveryRequestModule {}