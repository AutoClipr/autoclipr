import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminCouponsController, CouponsController } from './coupons.controller';
import { CouponsService } from './coupons.service';

describe('CouponsController', () => {
  let controller: CouponsController;
  let admin: AdminCouponsController;
  let service: jest.Mocked<CouponsService>;
  const user = { sub: 'u1', email: 'jane@example.com' };

  beforeEach(async () => {
    service = {
      validate: jest.fn().mockResolvedValue({ id: 'c1', code: 'CREATOR20', discountPaise: 8376 }),
      list: jest.fn().mockResolvedValue([]),
      getFeatured: jest.fn().mockResolvedValue({ code: 'SATURDAY25', value: 25 }),
      generateCodes: jest.fn().mockResolvedValue(['AC-7XK92P', 'AC-M4Q8ZT']),
      getWithStats: jest.fn().mockResolvedValue({ coupon: { id: 'c1' }, redemptionCount: 3 }),
      create: jest.fn().mockResolvedValue({ id: 'c1' }),
      setStatus: jest.fn().mockResolvedValue({ id: 'c1', status: 'paused' }),
      update: jest.fn().mockResolvedValue({ id: 'c1', value: 30 }),
      delete: jest.fn().mockResolvedValue({ deleted: true, id: 'c1' }),
      logActivity: jest.fn().mockResolvedValue(undefined),
      overview: jest.fn().mockResolvedValue({ rangeDays: 30 }),
      details: jest.fn().mockResolvedValue({ coupon: { id: 'c1' } }),
    } as unknown as jest.Mocked<CouponsService>;

    const moduleRef = await Test.createTestingModule({
      controllers: [CouponsController, AdminCouponsController],
      providers: [{ provide: CouponsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AdminGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(CouponsController);
    admin = moduleRef.get(AdminCouponsController);
  });

  describe('validate', () => {
    it('validates against the calling user, not a user id from the body', async () => {
      const result = await controller.validate(user as never, {
        code: 'CREATOR20',
        planId: 'creator',
        billingPeriod: 'monthly',
      });

      // The user id comes from the JWT — accepting one from the request would
      // let anyone check or burn coupons on another account.
      expect(service.validate).toHaveBeenCalledWith('CREATOR20', 'creator', 'monthly', 'u1');
      expect(result.success).toBe(true);
    });

    it('defaults the billing period to yearly', async () => {
      await controller.validate(user as never, { code: 'X', planId: 'creator' });

      expect(service.validate).toHaveBeenCalledWith('X', 'creator', 'yearly', 'u1');
    });
  });

  it('lists coupons', async () => {
    const result = await admin.list();

    expect(service.list).toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  it('returns detail with redemption stats', async () => {
    const result = await admin.detail('c1');

    expect(service.getWithStats).toHaveBeenCalledWith('c1');
    expect(result.data).toMatchObject({ redemptionCount: 3 });
  });

  it('creates a coupon attributed to the calling admin', async () => {
    await admin.create(user as never, {
      code: 'SUMMER20',
      type: 'percentage',
      value: 20,
    });

    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SUMMER20' }),
      'u1',
    );
  });

  it('returns the featured coupon', async () => {
    const result = await controller.featured();

    expect(result.data).toMatchObject({ code: 'SATURDAY25' });
  });

  it('does not put AdminGuard on featured — every signed-in user needs it', () => {
    const guards = Reflect.getMetadata('__guards__', CouponsController.prototype.featured) ?? [];

    expect(guards).not.toContain(AdminGuard);
  });

  it('edits a coupon', async () => {
    await admin.update(user, 'c1', { value: 30 });
    expect(service.logActivity).toHaveBeenCalledWith({ id: 'u1', email: 'jane@example.com' }, 'c1', 'updated', null, { value: 30 });

    expect(service.update).toHaveBeenCalledWith('c1', { value: 30 });
  });

  it('deletes a coupon', async () => {
    const result = await admin.remove(user, 'c1');
    expect(service.logActivity).toHaveBeenCalledWith(expect.anything(), 'c1', 'deleted');

    expect(service.delete).toHaveBeenCalledWith('c1');
    expect(result.data).toEqual({ deleted: true, id: 'c1' });
  });

  it('changes a coupon status', async () => {
    await admin.setStatus(user, 'c1', { status: 'paused' });
    expect(service.logActivity).toHaveBeenCalledWith(expect.anything(), 'c1', 'status.paused');

    expect(service.setStatus).toHaveBeenCalledWith('c1', 'paused');
  });

  it('serves overview and details, and logs creation', async () => {
    await admin.overview('90');
    expect(service.overview).toHaveBeenCalledWith(90);
    await admin.overview();
    expect(service.overview).toHaveBeenLastCalledWith(30);
    await expect(admin.details('c1')).resolves.toMatchObject({ data: { coupon: { id: 'c1' } } });
    await admin.create(user, { code: 'X', type: 'percentage', value: 10 } as never);
    expect(service.logActivity).toHaveBeenCalledWith(expect.anything(), 'c1', 'created', null, expect.objectContaining({ code: 'X' }));
  });

  it('requires authentication at the controller level', () => {
    const guards = Reflect.getMetadata('__guards__', CouponsController) ?? [];

    expect(guards).toEqual([JwtAuthGuard]);
  });


  it('does not put AdminGuard on validate — ordinary users apply coupons', () => {
    const guards = Reflect.getMetadata('__guards__', CouponsController.prototype.validate) ?? [];

    expect(guards).not.toContain(AdminGuard);
  });

  it('guards every admin route at the class level', () => {
    // Class-level rather than per-method: a route added later cannot ship
    // unauthorised because someone forgot a decorator.
    const guards = Reflect.getMetadata('__guards__', AdminCouponsController) ?? [];

    expect(guards).toEqual([JwtAuthGuard, AdminGuard]);
  });

  it('leaves the user controller without AdminGuard', () => {
    const guards = Reflect.getMetadata('__guards__', CouponsController) ?? [];

    expect(guards).toEqual([JwtAuthGuard]);
  });

  it('activates a coupon', async () => {
    await admin.activate({ sub: 'u2' }, 'c1');
    expect(service.logActivity).toHaveBeenCalledWith({ id: 'u2', email: null }, 'c1', 'status.active');

    expect(service.setStatus).toHaveBeenCalledWith('c1', 'active');
  });

  it('pauses a coupon', async () => {
    await admin.pause(user, 'c1');

    expect(service.setStatus).toHaveBeenCalledWith('c1', 'paused');
  });

  it('returns redemption history', async () => {
    const result = await admin.redemptions('c1');

    expect(service.getWithStats).toHaveBeenCalledWith('c1');
    expect(result.data).toHaveProperty('redemptions');
  });

  it('generates codes, defaulting the count', async () => {
    const result = await admin.generateCodes({});

    expect(service.generateCodes).toHaveBeenCalledWith(5, undefined);
    expect(result.data?.codes).toHaveLength(2);
  });

  it('passes a prefix and count through to generation', async () => {
    await admin.generateCodes({ count: 20, prefix: 'CREATOR' });

    expect(service.generateCodes).toHaveBeenCalledWith(20, 'CREATOR');
  });
});
