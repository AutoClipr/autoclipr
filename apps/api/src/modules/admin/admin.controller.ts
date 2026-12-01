import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiResponse } from '../../common/api-response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminService } from './admin.service';
import { CurrentAdmin } from '../../common/decorators/current-admin.decorator';
import type { AdminAccess } from '../../common/admin/permissions';
import { RequireAnyPermission, RequirePermissions } from '../../common/decorators/require-permissions.decorator';

@ApiTags('Admin')
@ApiBearerAuth('JWT')
@Controller('admin')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminController {
  constructor(private readonly service: AdminService) {}

  /** Shared by most admin pages; money figures are removed for roles without revenue.view. */
  @Get('stats')
  @RequireAnyPermission('dashboard.view', 'users.view', 'content.view', 'subscriptions.view', 'revenue.view', 'operations.view', 'affiliates.view', 'analytics.view')
  async stats(@CurrentAdmin() admin: AdminAccess, @Query('days') days?: string) {
    const data = await this.service.getExecutiveDashboard(days ? parseInt(days, 10) : 30);
    if (admin?.permissions.includes('revenue.view')) return ApiResponse.ok(data);
    const { revenue: _revenue, trends, ...rest } = data;
    void _revenue;
    const { revenueRupees: _r, ...otherTrends } = trends;
    void _r;
    return ApiResponse.ok({ ...rest, trends: otherTrends, revenue: null });
  }

  /** User directory for the Users page: ?page=1&pageSize=8&q=search */
  @Get('users')
  @RequirePermissions('users.view')
  async users(@Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('q') q?: string) {
    const data = await this.service.listUsers(page ? parseInt(page, 10) : 1, pageSize ? parseInt(pageSize, 10) : 8, q);
    return ApiResponse.ok(data);
  }

  /** Paid transactions for the Revenue page: ?page=1&pageSize=5&q=search */
  @Get('transactions')
  @RequirePermissions('revenue.view')
  async transactions(@Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('q') q?: string) {
    const data = await this.service.listTransactions(page ? parseInt(page, 10) : 1, pageSize ? parseInt(pageSize, 10) : 5, q);
    return ApiResponse.ok(data);
  }

  /** Subscription analytics for the last N days (7, 30, 90 or 365). */
  @Get('subscriptions/analytics')
  @RequirePermissions('subscriptions.view')
  async subscriptionAnalytics(@Query('range') range?: string, @Query('fresh') fresh?: string) {
    return ApiResponse.ok(await this.service.getSubscriptionAnalytics(parseInt(range ?? '30', 10), fresh === '1'));
  }

  /** Paged, filtered list of paid subscriptions. */
  @Get('subscriptions')
  @RequirePermissions('subscriptions.view')
  async subscriptions(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('plan') plan?: string,
    @Query('status') status?: string,
    @Query('cycle') cycle?: string,
    @Query('payment') payment?: string,
    @Query('renewal') renewal?: string,
    @Query('sort') sort?: string,
  ) {
    const SORTS = ['amount_desc', 'amount_asc', 'renewal_asc', 'renewal_desc', 'started_desc'] as const;
    const data = await this.service.listSubscriptions({
      page: parseInt(page ?? '1', 10),
      pageSize: parseInt(pageSize ?? '20', 10),
      q: q?.slice(0, 100),
      plan: plan || undefined,
      status: status || undefined,
      cycle: cycle || undefined,
      payment: payment || undefined,
      renewal: renewal || undefined,
      sort: (SORTS as readonly string[]).includes(sort ?? '') ? (sort as (typeof SORTS)[number]) : undefined,
    });
    return ApiResponse.ok(data);
  }

  /** One customer's profile, subscription and transaction history. */
  @Get('customers/:id/billing')
  @RequirePermissions('revenue.view')
  async customerBilling(@Param('id', new ParseUUIDPipe()) id: string) {
    const data = await this.service.getCustomerBilling(id);
    if (!data) throw new NotFoundException('User not found');
    return ApiResponse.ok(data);
  }

  @Get('audit-logs')
  @RequirePermissions('audit.view')
  async auditLogs(@Query('limit') limit?: string, @Query('days') days?: string) {
    const data = await this.service.getAuditLogs(
      limit ? parseInt(limit, 10) : 100,
      days  ? parseInt(days, 10)  : 30,
    );
    return ApiResponse.ok(data);
  }

  @Get('analytics')
  @RequirePermissions('analytics.view')
  async analytics(@Query('days') days?: string) {
    const data = await this.service.getAnalytics(days ? parseInt(days, 10) : 30);
    return ApiResponse.ok(data);
  }

  @Get('top-creators')
  @RequirePermissions('analytics.view')
  async topCreators(@Query('limit') limit?: string) {
    const data = await this.service.getTopCreators(limit ? parseInt(limit, 10) : 50);
    return ApiResponse.ok(data);
  }

  @Get('clips-by-user')
  @RequirePermissions('content.view')
  async clipsByUser(@Query('limit') limit?: string) {
    const data = await this.service.getClipsByUser(limit ? parseInt(limit, 10) : 50);
    return ApiResponse.ok(data);
  }

  @Get('errors')
  @RequirePermissions('operations.view')
  async errors(@Query('limit') limit?: string) {
    const data = await this.service.getErrors(limit ? parseInt(limit, 10) : 50);
    return ApiResponse.ok(data);
  }
}
