import { Module, forwardRef } from '@nestjs/common';
import { InvoicePdfService } from '@autoclipr/emails';
import { UsersModule } from '../users/users.module';
import { AffiliatesModule } from '../affiliates/affiliates.module';
import { RetentionModule } from '../retention/retention.module';
import { CouponsModule } from '../coupons/coupons.module';
import { CampaignsModule } from '../campaigns/campaigns.module';
import { BillingController } from './billing.controller';
import { DodoService } from './dodo.service';
import { SubscriptionsService } from './subscriptions.service';
import { AdminGuard } from '../../common/guards/admin.guard';
import { DodoPaymentProvider } from './payments/dodo-payment.provider';
import { RazorpayPaymentProvider } from './payments/razorpay-payment.provider';
import { GatewayConfigService } from './payments/gateway-config.service';
import { GatewayResolver } from './payments/gateway-resolver';
import { PaymentService } from './payments/payment.service';
import { PaymentGatewaysAdminController, PaymentRefundsAdminController, PaymentsController } from './payments/payments.controller';

@Module({
  imports: [UsersModule, AffiliatesModule, RetentionModule, forwardRef(() => CouponsModule), forwardRef(() => CampaignsModule)],
  controllers: [BillingController, PaymentsController, PaymentGatewaysAdminController, PaymentRefundsAdminController],
  providers: [
    DodoService,
    SubscriptionsService,
    InvoicePdfService,
    AdminGuard,
    DodoPaymentProvider,
    RazorpayPaymentProvider,
    GatewayConfigService,
    GatewayResolver,
    PaymentService,
  ],
  exports: [DodoService, SubscriptionsService, PaymentService, GatewayConfigService],
})
export class BillingModule {}
