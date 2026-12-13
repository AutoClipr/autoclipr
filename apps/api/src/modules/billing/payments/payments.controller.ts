import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { ApiResponse } from '../../../common/api-response';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { AdminGuard } from '../../../common/guards/admin.guard';
import { JwtAuthGuard, type AuthUser } from '../../../common/guards/jwt-auth.guard';
import type { GatewayPatch } from './gateway-config.service';
import { GatewayConfigService } from './gateway-config.service';
import { PaymentService } from './payment.service';

class PaymentOptionsQuery {
  @IsString()
  @Length(2, 20)
  planId!: string;

  @IsOptional()
  @IsIn(['monthly', 'yearly'])
  billingPeriod?: 'monthly' | 'yearly';

  @IsOptional()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string;
}

class VerifyRazorpayDto {
  @IsString()
  @Matches(/^order_[A-Za-z0-9]+$/)
  razorpay_order_id!: string;

  @IsString()
  @Matches(/^pay_[A-Za-z0-9]+$/)
  razorpay_payment_id!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  razorpay_signature!: string;
}

class RefundDto {
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(100_000_000)
  amountMinor?: number;
}

const actorOf = (u: AuthUser) => ({ id: u.sub, email: u.email ?? null });

function stringHeaders(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') out[k] = v;
  return out;
}

@ApiTags('Billing')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentService) {}

  /** Gateways the signed-in user may pay with for this plan, the default first. */
  @Get('billing/payment-options')
  @ApiBearerAuth('JWT')
  @UseGuards(JwtAuthGuard)
  async options(@CurrentUser() user: AuthUser, @Query() q: PaymentOptionsQuery) {
    return ApiResponse.ok(await this.payments.checkoutOptions(user.sub, q.planId, q.billingPeriod ?? 'monthly', q.country));
  }

  /** Razorpay Checkout success handler: verified server-side before anything is granted. */
  @Post('billing/razorpay/verify')
  @HttpCode(200)
  @ApiBearerAuth('JWT')
  @UseGuards(JwtAuthGuard)
  async verifyRazorpay(@CurrentUser() user: AuthUser, @Body() dto: VerifyRazorpayDto) {
    const data = await this.payments.verifyRazorpayPayment(user.sub, {
      orderId: dto.razorpay_order_id,
      paymentId: dto.razorpay_payment_id,
      signature: dto.razorpay_signature,
    });
    return ApiResponse.ok(data);
  }

  /** Razorpay webhooks. Signature checked against the raw body. */
  @Post('webhooks/razorpay')
  @HttpCode(200)
  async razorpayWebhook(@Req() req: RawBodyRequest<Request>) {
    const raw = req.rawBody?.toString('utf8') ?? '';
    const result = await this.payments.handleRazorpayWebhook(raw, stringHeaders(req));
    return { received: true, ...result };
  }
}

/** Admin → Feature Management → Payment Gateways. settings.manage is Super Admin only. */
@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/payment-gateways')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('settings.manage')
export class PaymentGatewaysAdminController {
  constructor(
    private readonly payments: PaymentService,
    private readonly config: GatewayConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Gateways with config, health and routing' })
  async all() {
    return ApiResponse.ok(await this.payments.adminOverview());
  }

  @Get('audit')
  async audit(@Query('limit') limit?: string) {
    return ApiResponse.ok(await this.config.auditLog(Number(limit) || 50));
  }

  /** Body: { routing: 'auto' | 'dodo' | 'razorpay' }. Declared before :provider. */
  @Patch('routing')
  async routing(@CurrentUser() user: AuthUser, @Body() body: { routing?: unknown }) {
    return ApiResponse.ok({ routing: await this.config.setRouting(actorOf(user), body?.routing) });
  }

  @Patch(':provider')
  @ApiOperation({ summary: 'Update one gateway (validated, audited)' })
  async update(@CurrentUser() user: AuthUser, @Param('provider') provider: string, @Body() body: GatewayPatch) {
    await this.config.update(actorOf(user), provider, body);
    return ApiResponse.ok(await this.payments.adminOverview());
  }

  @Post(':provider/test')
  @HttpCode(200)
  async test(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    return ApiResponse.ok(await this.payments.testConnection(actorOf(user), provider));
  }
}

/** Refunds, routed to the provider that took the payment. */
@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin/payments')
@UseGuards(JwtAuthGuard, AdminGuard)
@RequirePermissions('refunds.manage')
export class PaymentRefundsAdminController {
  constructor(private readonly payments: PaymentService) {}

  /** Which of a customer's transactions can be refunded here, and how much is left. */
  @Get('refundable')
  async refundable(@Query('userId') userId: string) {
    return ApiResponse.ok(await this.payments.refundableForUser(userId ?? ''));
  }

  @Post('orders/:id/refund')
  @HttpCode(200)
  async refund(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: RefundDto) {
    return ApiResponse.ok(await this.payments.refund(actorOf(user), id, dto.amountMinor));
  }
}
