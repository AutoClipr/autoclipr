import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

function makeService(overrides: Partial<Record<keyof AdminService, jest.Mock>> = {}) {
  return {
    getExecutiveDashboard: jest.fn().mockResolvedValue({ ok: true }),
    getAuditLogs: jest.fn().mockResolvedValue({ entries: [], total: 0 }),
    getAnalytics: jest.fn().mockResolvedValue({ days: 30 }),
    getTopCreators: jest.fn().mockResolvedValue([]),
    getClipsByUser: jest.fn().mockResolvedValue([]),
    getErrors: jest.fn().mockResolvedValue({ entries: [], summary: {} }),
    listUsers: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    listTransactions: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    getCustomerBilling: jest.fn().mockResolvedValue({ user: { id: 'u' } }),
    getSubscriptionAnalytics: jest.fn().mockResolvedValue({ rangeDays: 30 }),
    listSubscriptions: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    ...overrides,
  } as unknown as AdminService;
}

describe('AdminController', () => {
  describe('stats', () => {
    it('returns the executive dashboard wrapped in ApiResponse', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      const result = await controller.stats({ permissions: ['revenue.view'] } as never);
      expect(service.getExecutiveDashboard).toHaveBeenCalledWith(30);
      expect(result).toEqual({ success: true, data: { ok: true }, meta: undefined });
    });

    it('removes revenue figures for admins without revenue.view', async () => {
      const service = makeService({
        getExecutiveDashboard: jest.fn().mockResolvedValue({ users: 1, revenue: { mrrRupees: 5 }, trends: { revenueRupees: 1, clips: 2 } }),
      });
      const controller = new AdminController(service);
      const result = await controller.stats({ permissions: ['users.view'] } as never, '7');
      expect(service.getExecutiveDashboard).toHaveBeenCalledWith(7);
      expect(result.data).toEqual({ users: 1, revenue: null, trends: { clips: 2 } });
    });
  });

  describe('subscriptions', () => {
    it('passes range and refresh to analytics', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.subscriptionAnalytics('90', '1');
      expect(service.getSubscriptionAnalytics).toHaveBeenCalledWith(90, true);
      await controller.subscriptionAnalytics();
      expect(service.getSubscriptionAnalytics).toHaveBeenLastCalledWith(30, false);
    });

    it('parses list filters and ignores unknown sorts', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.subscriptions('2', '10', 'amy', 'pro', 'active', 'yearly', 'paid', '7d', 'amount_desc');
      expect(service.listSubscriptions).toHaveBeenCalledWith({ page: 2, pageSize: 10, q: 'amy', plan: 'pro', status: 'active', cycle: 'yearly', payment: 'paid', renewal: '7d', sort: 'amount_desc' });
      await controller.subscriptions(undefined, undefined, undefined, '', '', '', '', '', 'bogus');
      expect(service.listSubscriptions).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, q: undefined, plan: undefined, status: undefined, cycle: undefined, payment: undefined, renewal: undefined, sort: undefined });
    });
  });

  describe('transactions / customerBilling', () => {
    it('parses paging and returns customer billing', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.transactions('3', '5', 'inv');
      expect(service.listTransactions).toHaveBeenCalledWith(3, 5, 'inv');
      await controller.transactions();
      expect(service.listTransactions).toHaveBeenLastCalledWith(1, 5, undefined);
      await expect(controller.customerBilling('u')).resolves.toEqual({ success: true, data: { user: { id: 'u' } }, meta: undefined });
    });

    it('404s for an unknown customer', async () => {
      const controller = new AdminController(makeService({ getCustomerBilling: jest.fn().mockResolvedValue(null) }));
      await expect(controller.customerBilling('x')).rejects.toThrow('User not found');
    });
  });

  describe('auditLogs', () => {
    it('parses limit/days query params', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.auditLogs('20', '5');
      expect(service.getAuditLogs).toHaveBeenCalledWith(20, 5);
    });

    it('defaults limit/days when query params are absent', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.auditLogs(undefined, undefined);
      expect(service.getAuditLogs).toHaveBeenCalledWith(100, 30);
    });
  });

  describe('analytics', () => {
    it('parses the days query param', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.analytics('14');
      expect(service.getAnalytics).toHaveBeenCalledWith(14);
    });

    it('defaults days to 30', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.analytics(undefined);
      expect(service.getAnalytics).toHaveBeenCalledWith(30);
    });
  });

  describe('topCreators', () => {
    it('parses the limit query param', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.topCreators('5');
      expect(service.getTopCreators).toHaveBeenCalledWith(5);
    });

    it('defaults limit to 50', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.topCreators(undefined);
      expect(service.getTopCreators).toHaveBeenCalledWith(50);
    });
  });

  describe('clipsByUser', () => {
    it('parses the limit query param', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.clipsByUser('7');
      expect(service.getClipsByUser).toHaveBeenCalledWith(7);
    });

    it('defaults limit to 50', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.clipsByUser(undefined);
      expect(service.getClipsByUser).toHaveBeenCalledWith(50);
    });
  });

  describe('errors', () => {
    it('parses the limit query param', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.errors('11');
      expect(service.getErrors).toHaveBeenCalledWith(11);
    });

    it('defaults limit to 50', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await controller.errors(undefined);
      expect(service.getErrors).toHaveBeenCalledWith(50);
    });
  });

  describe('users', () => {
    it('parses paging params and wraps the result', async () => {
      const service = makeService();
      const controller = new AdminController(service);
      await expect(controller.users('2', '8', 'kk')).resolves.toEqual({ success: true, data: { items: [], total: 0 }, meta: undefined });
      expect(service.listUsers).toHaveBeenCalledWith(2, 8, 'kk');
      await controller.users();
      expect(service.listUsers).toHaveBeenLastCalledWith(1, 8, undefined);
    });
  });
});
