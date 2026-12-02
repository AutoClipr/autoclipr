import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DodoService } from '../billing/dodo.service';
import { Coupon, CouponsRepository } from './coupons.repository';
import { CouponsService } from './coupons.service';

const NOW = new Date('2026-09-15T12:00:00.000Z');
const DAY = 86_400_000;

function coupon(overrides: Partial<Coupon> = {}): Coupon {
  return {
    id: 'c1',
    code: 'CREATOR25',
    type: 'percentage',
    value: 25,
    status: 'active',
    starts_at: null,
    expires_at: null,
    max_uses: 1000,
    used_count: 10,
    max_uses_per_user: 1,
    applicable_plans: [],
    visibility: 'public',
    dodo_discount_id: 'dis_1',
    description: null,
    created_by: 'admin-1',
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...overrides,
  };
}

describe('CouponsService', () => {
  let service: CouponsService;
  let repo: jest.Mocked<CouponsRepository>;
  let dodo: jest.Mocked<DodoService>;

  beforeEach(async () => {
    jest.useFakeTimers().setSystemTime(NOW);

    repo = {
      findByCode: jest.fn().mockResolvedValue(coupon()),
      findById: jest.fn().mockResolvedValue(coupon()),
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(async (e) => ({ ...coupon(), ...e })),
      update: jest.fn().mockImplementation(async (_id, p) => ({ ...coupon(), ...p })),
      countUserRedemptions: jest.fn().mockResolvedValue(0),
      redeemAtomic: jest.fn().mockResolvedValue(11),
      findFeatured: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue(undefined),
      listRedemptions: jest.fn().mockResolvedValue([]),
      getRedemptionSummary: jest.fn().mockResolvedValue({ redemptions: 0, discountPaise: 0 }),
      existingCodes: jest.fn().mockResolvedValue(new Set<string>()),
      redemptionsSince: jest.fn().mockResolvedValue([]),
      paidCheckoutCount: jest.fn().mockResolvedValue(0),
      people: jest.fn().mockResolvedValue({}),
      redemptionHistory: jest.fn().mockResolvedValue([]),
      audit: jest.fn().mockResolvedValue(undefined),
      activity: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<CouponsRepository>;

    dodo = {
      createDiscount: jest.fn().mockResolvedValue({ discount_id: 'dis_new' }),
      updateDiscount: jest.fn().mockResolvedValue({}),
      deleteDiscount: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DodoService>;

    const moduleRef = await Test.createTestingModule({
      providers: [
        CouponsService,
        { provide: CouponsRepository, useValue: repo },
        { provide: DodoService, useValue: dodo },
      ],
    }).compile();

    service = moduleRef.get(CouponsService);
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('validate', () => {
    it('accepts a live coupon and values the discount against the plan price', async () => {
      const result = await service.validate('CREATOR25', 'creator', 'monthly', 'u1');

      // Creator monthly is ₹599 = 59900 paise; 25% = 14975.
      expect(result).toMatchObject({
        id: 'c1',
        code: 'CREATOR25',
        type: 'percentage',
        value: 25,
        discountPaise: 14_975,
        description: '25% off',
      });
    });

    it('values a monthly discount against the monthly price', async () => {
      const result = await service.validate('CREATOR25', 'creator', 'monthly', 'u1');

      expect(result.discountPaise).toBe(14_975); // 25% of ₹599
    });

    it('rejects an unknown code', async () => {
      repo.findByCode.mockResolvedValue(null);

      await expect(service.validate('NOPE', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'That coupon code is not valid.',
      );
    });

    it.each(['draft', 'paused', 'expired', 'exhausted'] as const)(
      'rejects a %s coupon without revealing that the code exists',
      async (status) => {
        repo.findByCode.mockResolvedValue(coupon({ status }));

        // Same message as an unknown code on purpose: a distinct error would
        // confirm to someone guessing codes that they found a real one.
        await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
          'That coupon code is not valid.',
        );
      },
    );

    it('rejects a coupon whose start date has not arrived', async () => {
      repo.findByCode.mockResolvedValue(
        coupon({ starts_at: new Date(NOW.getTime() + DAY).toISOString() }),
      );

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'not active yet',
      );
    });

    it('rejects an expired coupon', async () => {
      repo.findByCode.mockResolvedValue(
        coupon({ expires_at: new Date(NOW.getTime() - DAY).toISOString() }),
      );

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'has expired',
      );
    });

    it('rejects a coupon that has hit its usage cap', async () => {
      repo.findByCode.mockResolvedValue(coupon({ max_uses: 50, used_count: 50 }));

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'fully redeemed',
      );
    });

    it('allows an uncapped coupon regardless of use count', async () => {
      repo.findByCode.mockResolvedValue(coupon({ max_uses: null, used_count: 99_999 }));

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).resolves.toBeDefined();
    });

    it('rejects a coupon that does not cover the chosen plan', async () => {
      repo.findByCode.mockResolvedValue(coupon({ applicable_plans: ['business'] }));

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'does not apply to this plan',
      );
    });

    it('accepts a business-only coupon when no plan is given, and reports its plans', async () => {
      repo.findByCode.mockResolvedValue(coupon({ applicable_plans: ['business'], value: 25 }));

      const result = await service.validate('BIZ25', undefined, 'monthly', 'u1');

      expect(result.applicablePlans).toEqual(['business']);
      // Priced for the coupon's own plan, not Creator: 25% of ₹1999.
      expect(result.originalPaise).toBe(199_900);
      expect(result.discountPaise).toBe(49_975);
    });

    it('still rejects a business-only coupon when checkout asks about Creator', async () => {
      repo.findByCode.mockResolvedValue(coupon({ applicable_plans: ['business'] }));

      await expect(service.validate('BIZ25', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { error: 'COUPON_PLAN_NOT_ELIGIBLE' },
      });
    });

    it('treats an empty plan list as applying to every plan', async () => {
      repo.findByCode.mockResolvedValue(coupon({ applicable_plans: [] }));

      await expect(
        service.validate('CREATOR25', 'business', 'monthly', 'u1'),
      ).resolves.toBeDefined();
    });

    it('rejects a user who has hit their per-user limit', async () => {
      repo.countUserRedemptions.mockResolvedValue(1);

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).rejects.toThrow(
        'already used this coupon',
      );
    });

    it('allows a second use when the per-user limit permits it', async () => {
      repo.findByCode.mockResolvedValue(coupon({ max_uses_per_user: 3 }));
      repo.countUserRedemptions.mockResolvedValue(1);

      await expect(service.validate('CREATOR25', 'creator', 'monthly', 'u1')).resolves.toBeDefined();
    });

    it('values non-monetary coupon types at zero', async () => {
      // A trial defers payment and credits add value without touching price,
      // so counting either as revenue given away would misreport campaign cost.
      repo.findByCode.mockResolvedValue(coupon({ type: 'free_trial', value: 30 }));
      const trial = await service.validate('TRIAL30', 'creator', 'monthly', 'u1');
      expect(trial).toMatchObject({ discountPaise: 0, description: '30 days free' });

      repo.findByCode.mockResolvedValue(coupon({ type: 'free_credits', value: 500 }));
      const credits = await service.validate('BONUS', 'creator', 'monthly', 'u1');
      expect(credits).toMatchObject({ discountPaise: 0, description: '500 bonus credits' });
    });

    it('singularises a one-day trial', async () => {
      repo.findByCode.mockResolvedValue(coupon({ type: 'free_trial', value: 1 }));

      const result = await service.validate('TRIAL1', 'creator', 'monthly', 'u1');

      expect(result.description).toBe('1 day free');
    });

    it('values a discount on an unknown plan at zero rather than throwing', async () => {
      const result = await service.validate('CREATOR25', 'mystery', 'monthly', 'u1');

      expect(result.discountPaise).toBe(0);
    });
  });

  describe('redeem', () => {
    it('returns true when the atomic claim succeeds', async () => {
      await expect(service.redeem('c1', 'u1', 'creator', 1000)).resolves.toBe(true);
      expect(repo.redeemAtomic).toHaveBeenCalledWith('c1', 'u1', 'creator', 1000);
    });

    it('returns false when the claim is refused', async () => {
      repo.redeemAtomic.mockResolvedValue(null);

      await expect(service.redeem('c1', 'u1', 'creator', 0)).resolves.toBe(false);
    });
  });

  describe('create', () => {
    it('uppercases the code and mirrors a percentage coupon to Dodo', async () => {
      repo.findByCode.mockResolvedValue(null);

      await service.create(
        { code: 'summer25', type: 'percentage', value: 25, max_uses: 500 },
        'admin-1',
      );

      // Dodo takes basis points, so 20% is 2000 — getting this wrong would
      // give a 20x or 1/100th discount.
      expect(dodo.createDiscount).toHaveBeenCalledWith({
        code: 'SUMMER25',
        amount: 2500,
        expiresAt: null,
        usageLimit: 500,
      });
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'SUMMER25', dodo_discount_id: 'dis_new' }),
      );
    });

    it('does not touch Dodo for trial or credit coupons', async () => {
      repo.findByCode.mockResolvedValue(null);

      await service.create({ code: 'BONUS', type: 'free_credits', value: 500 }, 'admin-1');

      expect(dodo.createDiscount).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ dodo_discount_id: null }),
      );
    });

    it('refuses a duplicate code', async () => {
      repo.findByCode.mockResolvedValue(coupon());

      await expect(
        service.create({ code: 'CREATOR25', type: 'percentage', value: 25 }, 'admin-1'),
      ).rejects.toThrow('already exists');
      expect(repo.create).not.toHaveBeenCalled();
    });

    it.each([0, 101, 500])('refuses a percentage of %i', async (value) => {
      repo.findByCode.mockResolvedValue(null);

      await expect(
        service.create({ code: 'BAD', type: 'percentage', value }, 'admin-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('does not create the coupon when the Dodo mirror fails', async () => {
      repo.findByCode.mockResolvedValue(null);
      dodo.createDiscount.mockRejectedValue(new Error('dodo rejected the code'));

      // Saving it anyway would mean the code validates here and then charges
      // full price at checkout — worse than refusing to create it.
      await expect(
        service.create({ code: 'SUMMER25', type: 'percentage', value: 25 }, 'admin-1'),
      ).rejects.toThrow('dodo rejected the code');
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('defaults to draft, public, one-per-user and every plan', async () => {
      repo.findByCode.mockResolvedValue(null);

      await service.create({ code: 'BONUS', type: 'free_credits', value: 100 }, 'admin-1');

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'draft',
          visibility: 'public',
          max_uses_per_user: 1,
          applicable_plans: [],
          max_uses: null,
          created_by: 'admin-1',
        }),
      );
    });
  });

  describe('discount range', () => {
    it.each([1, 10, 15, 20, 24, 25, 50, 100])('accepts %i%%', async (value) => {
      repo.findByCode.mockResolvedValue(null);

      await expect(
        service.create({ code: `PCT${value}`, type: 'percentage', value }, 'admin-1'),
      ).resolves.toBeDefined();
    });

    it('rejects 0%', async () => {
      repo.findByCode.mockResolvedValue(null);

      await expect(
        service.create({ code: 'ZERO', type: 'percentage', value: 0 }, 'admin-1'),
      ).rejects.toThrow('between 1% and 100%');
      // Rejected before the mirror, so no orphan discount is left at Dodo.
      expect(dodo.createDiscount).not.toHaveBeenCalled();
    });

    it('rejects 101%', async () => {
      repo.findByCode.mockResolvedValue(null);

      await expect(
        service.create({ code: 'OVER', type: 'percentage', value: 101 }, 'admin-1'),
      ).rejects.toThrow('between 1% and 100%');
    });

    it('does not apply the percentage range to free_trial days', async () => {
      repo.findByCode.mockResolvedValue(null);

      // `value` means days here, not a percentage.
      await expect(
        service.create({ code: 'TRY7', type: 'free_trial', value: 7 }, 'admin-1'),
      ).resolves.toBeDefined();
    });

    it('does not apply the percentage range to free_credits', async () => {
      repo.findByCode.mockResolvedValue(null);

      await expect(
        service.create({ code: 'BONUS10', type: 'free_credits', value: 10 }, 'admin-1'),
      ).resolves.toBeDefined();
    });

    it('blocks an edit that would take a percentage coupon above 100%', async () => {
      await expect(service.update('c1', { value: 101 })).rejects.toThrow('between 1% and 100%');
      expect(dodo.updateDiscount).not.toHaveBeenCalled();
    });
  });

  describe('monthly only', () => {
    it('refuses any coupon on a yearly plan', async () => {
      repo.findByCode.mockResolvedValue(coupon({ type: 'percentage', value: 25 }));
      repo.countUserRedemptions.mockResolvedValue(0);

      await expect(service.validate('X', 'pro', 'yearly', 'u1')).rejects.toMatchObject({ code: 'COUPON_MONTHLY_ONLY' });
      await expect(service.validate('X', 'pro', 'yearly', 'u1')).rejects.toThrow('Coupons apply to monthly plans only');
      await expect(service.validate('X', 'pro', 'monthly', 'u1')).resolves.toMatchObject({ valid: true });
    });
  });

  describe('rejection codes', () => {
    it.each([
      ['COUPON_INACTIVE', { status: 'paused' as const }],
      ['COUPON_NOT_STARTED', { starts_at: new Date(NOW.getTime() + DAY).toISOString() }],
      ['COUPON_EXPIRED', { expires_at: new Date(NOW.getTime() - DAY).toISOString() }],
      ['COUPON_EXHAUSTED', { max_uses: 5, used_count: 5 }],
    ])('reports %s', async (code, overrides) => {
      repo.findByCode.mockResolvedValue(coupon(overrides as never));

      await expect(service.validate('X', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { valid: false, error: code },
      });
    });

    it('reports COUPON_NOT_FOUND for an unknown code', async () => {
      repo.findByCode.mockResolvedValue(null);

      await expect(service.validate('NOPE', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { error: 'COUPON_NOT_FOUND' },
      });
    });

    it('reports COUPON_PLAN_NOT_ELIGIBLE for the wrong plan', async () => {
      repo.findByCode.mockResolvedValue(coupon({ applicable_plans: ['business'] }));

      await expect(service.validate('X', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { error: 'COUPON_PLAN_NOT_ELIGIBLE' },
      });
    });

    it('reports COUPON_USER_LIMIT_REACHED once the user is at their cap', async () => {
      repo.findByCode.mockResolvedValue(coupon({ max_uses_per_user: 1 }));
      repo.countUserRedemptions.mockResolvedValue(1);

      await expect(service.validate('X', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { error: 'COUPON_USER_LIMIT_REACHED' },
      });
    });

    it('gives a paused coupon the same wording as an unknown one', async () => {
      repo.findByCode.mockResolvedValue(coupon({ status: 'paused' }));

      // Different code for our logs, identical prose — confirming a paused
      // code exists tells an enumerator they guessed a real one.
      await expect(service.validate('X', 'creator', 'monthly', 'u1')).rejects.toMatchObject({
        response: { message: 'That coupon code is not valid.' },
      });
    });
  });

  describe('server-side pricing', () => {
    it('computes original, discount and final amounts itself', async () => {
      repo.findByCode.mockResolvedValue(coupon({ type: 'percentage', value: 25 }));
      repo.countUserRedemptions.mockResolvedValue(0);

      const result = await service.validate('X', 'creator', 'monthly', 'u1');

      // Creator monthly is 59900 paise; 25% off leaves 44925.
      expect(result).toMatchObject({
        valid: true,
        discountPercentage: 25,
        originalPaise: 59900,
        discountPaise: 14975,
        finalPaise: 44925,
        currency: 'INR',
      });
    });

    it('never returns a negative final amount', async () => {
      repo.findByCode.mockResolvedValue(coupon({ type: 'percentage', value: 100 }));
      repo.countUserRedemptions.mockResolvedValue(0);

      const result = await service.validate('X', 'creator', 'monthly', 'u1');

      expect(result.finalPaise).toBe(0);
    });
  });

  describe('getFeatured', () => {
    it('returns just what the banner needs', async () => {
      repo.findFeatured.mockResolvedValue(
        coupon({ code: 'WELCOME25', type: 'percentage', value: 25, applicable_plans: ['creator'] }),
      );

      await expect(service.getFeatured()).resolves.toEqual({
        code: 'WELCOME25',
        type: 'percentage',
        value: 25,
        description: '25% off',
        applicablePlans: ['creator'],
      });
    });

    it('returns null when there is nothing to advertise', async () => {
      repo.findFeatured.mockResolvedValue(null);

      await expect(service.getFeatured()).resolves.toBeNull();
    });

    it.each([
      ['free_trial', 14, '14 days free'],
      ['free_credits', 500, '500 bonus credits'],
    ])('describes a %s coupon', async (type, value, expected) => {
      repo.findFeatured.mockResolvedValue(coupon({ type: type as never, value }));

      await expect(service.getFeatured()).resolves.toMatchObject({ description: expected });
    });
  });

  describe('update', () => {
    it('updates Dodo before the local row when a mirrored field changes', async () => {
      const order: string[] = [];
      dodo.updateDiscount.mockImplementation(async () => {
        order.push('dodo');
        return {} as never;
      });
      repo.update.mockImplementation(async () => {
        order.push('local');
        return coupon();
      });

      await service.update('c1', { value: 30 });

      // Local-first would leave us advertising a discount Dodo may reject,
      // which the user only discovers at the payment screen.
      expect(order).toEqual(['dodo', 'local']);
      expect(dodo.updateDiscount).toHaveBeenCalledWith('dis_1', { amount: 3000 });
    });

    it('sends only the fields that changed', async () => {
      await service.update('c1', { expires_at: '2026-12-01T00:00:00.000Z' });

      expect(dodo.updateDiscount).toHaveBeenCalledWith('dis_1', {
        expiresAt: '2026-12-01T00:00:00.000Z',
      });
    });

    it('leaves everything unchanged when Dodo rejects the edit', async () => {
      dodo.updateDiscount.mockRejectedValue(new Error('dodo said no'));

      await expect(service.update('c1', { value: 30 })).rejects.toThrow('dodo said no');
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('does not call Dodo for fields it does not know about', async () => {
      await service.update('c1', { description: 'Autumn campaign', max_uses_per_user: 3 });

      expect(dodo.updateDiscount).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ description: 'Autumn campaign', max_uses_per_user: 3 }),
      );
    });

    it('does not call Dodo for an unmirrored coupon type', async () => {
      repo.findById.mockResolvedValue(coupon({ type: 'free_credits', dodo_discount_id: null }));

      await service.update('c1', { value: 750 });

      expect(dodo.updateDiscount).not.toHaveBeenCalled();
    });

    it('refuses a usage cap below what has already been redeemed', async () => {
      repo.findById.mockResolvedValue(coupon({ used_count: 40 }));

      await expect(service.update('c1', { max_uses: 10 })).rejects.toThrow(
        'already been redeemed 40 times',
      );
      expect(dodo.updateDiscount).not.toHaveBeenCalled();
    });

    it.each([0, 101])('refuses a percentage of %i', async (value) => {
      await expect(service.update('c1', { value })).rejects.toThrow(BadRequestException);
    });

    it('revives an exhausted coupon when the cap is raised', async () => {
      repo.findById.mockResolvedValue(coupon({ status: 'exhausted', max_uses: 50, used_count: 50 }));

      await service.update('c1', { max_uses: 200 });

      // Otherwise it would sit dead with room left on it.
      expect(repo.update).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'active' }));
    });

    it('does not revive an exhausted coupon on an unrelated edit', async () => {
      repo.findById.mockResolvedValue(coupon({ status: 'exhausted', max_uses: 50, used_count: 50 }));

      await service.update('c1', { description: 'note' });

      expect(repo.update).toHaveBeenCalledWith('c1', expect.not.objectContaining({ status: 'active' }));
    });

    it('honours an explicit status over the revive rule', async () => {
      repo.findById.mockResolvedValue(coupon({ status: 'exhausted', max_uses: 50, used_count: 50 }));

      await service.update('c1', { max_uses: 200, status: 'paused' });

      expect(repo.update).toHaveBeenCalledWith('c1', expect.objectContaining({ status: 'paused' }));
    });

    it('throws for an unknown coupon', async () => {
      repo.findById.mockResolvedValue(null);

      await expect(service.update('nope', { value: 30 })).rejects.toThrow(NotFoundException);
    });
  });

  describe('delete', () => {
    it('deletes an unused coupon and its Dodo mirror', async () => {
      repo.findById.mockResolvedValue(coupon({ used_count: 0 }));

      await expect(service.delete('c1')).resolves.toEqual({ deleted: true, id: 'c1' });
      expect(dodo.deleteDiscount).toHaveBeenCalledWith('dis_1');
      expect(repo.delete).toHaveBeenCalledWith('c1');
    });

    it('refuses to delete a coupon that has been redeemed', async () => {
      repo.findById.mockResolvedValue(coupon({ used_count: 823 }));

      // coupon_redemptions cascades from this row, so deleting would erase
      // the campaign revenue history the table exists to record.
      await expect(service.delete('c1')).rejects.toThrow('redeemed 823 times');
      expect(repo.delete).not.toHaveBeenCalled();
      expect(dodo.deleteDiscount).not.toHaveBeenCalled();
    });

    it('singularises the refusal for a single redemption', async () => {
      repo.findById.mockResolvedValue(coupon({ used_count: 1 }));

      await expect(service.delete('c1')).rejects.toThrow('redeemed 1 time.');
    });

    it('still deletes locally when the Dodo mirror cannot be removed', async () => {
      repo.findById.mockResolvedValue(coupon({ used_count: 0 }));
      dodo.deleteDiscount.mockRejectedValue(new Error('already gone'));

      // An orphaned Dodo discount whose code no longer exists here can never
      // be validated, so it is inert — better than leaving the admin stuck.
      await expect(service.delete('c1')).resolves.toEqual({ deleted: true, id: 'c1' });
      expect(repo.delete).toHaveBeenCalledWith('c1');
    });

    it('skips Dodo entirely for an unmirrored coupon', async () => {
      repo.findById.mockResolvedValue(
        coupon({ used_count: 0, type: 'free_credits', dodo_discount_id: null }),
      );

      await service.delete('c1');

      expect(dodo.deleteDiscount).not.toHaveBeenCalled();
      expect(repo.delete).toHaveBeenCalledWith('c1');
    });

    it('throws for an unknown coupon', async () => {
      repo.findById.mockResolvedValue(null);

      await expect(service.delete('nope')).rejects.toThrow(NotFoundException);
    });
  });

  describe('setStatus', () => {
    it('updates the status', async () => {
      await service.setStatus('c1', 'paused');

      expect(repo.update).toHaveBeenCalledWith('c1', { status: 'paused' });
    });

    it('throws for an unknown coupon', async () => {
      repo.findById.mockResolvedValue(null);

      await expect(service.setStatus('nope', 'paused')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getWithStats', () => {
    it('returns the coupon with its redemption totals', async () => {
      repo.getRedemptionSummary.mockResolvedValue({ redemptions: 823, discountPaise: 32_100_000 });
      repo.listRedemptions.mockResolvedValue([]);

      const result = await service.getWithStats('c1');

      // Distinct names: the count and the history list are different shapes.
      expect(result).toMatchObject({ redemptionCount: 823, discountPaise: 32_100_000 });
      expect(result.redemptions).toEqual([]);
      expect(result.coupon.code).toBe('CREATOR25');
    });

    it('throws for an unknown coupon', async () => {
      repo.findById.mockResolvedValue(null);

      await expect(service.getWithStats('nope')).rejects.toThrow(NotFoundException);
    });
  });

  describe('list', () => {
    it('delegates to the repository', async () => {
      await service.list();
      expect(repo.list).toHaveBeenCalled();
    });
  });

  describe('generateCodes', () => {
    it('returns the requested number of unique codes with the default prefix', async () => {
      const codes = await service.generateCodes(10);

      expect(codes).toHaveLength(10);
      expect(new Set(codes).size).toBe(10);
      codes.forEach((c) => expect(c).toMatch(/^AC-[2-9A-HJ-NP-Z]{6}$/));
    });

    it('honours a prefix', async () => {
      const codes = await service.generateCodes(3, 'creator');

      codes.forEach((c) => expect(c.startsWith('CREATOR-')).toBe(true));
    });

    it('never emits a code that already exists', async () => {
      // Force a collision on the first draw by claiming everything the
      // generator could produce with this alphabet is taken but one.
      const spy = jest.spyOn(Math, 'random');
      repo.existingCodes.mockResolvedValue(new Set(['AC-222222']));
      // First six draws produce AC-222222 (index 0 of the alphabet).
      for (let i = 0; i < 6; i += 1) spy.mockReturnValueOnce(0);

      const [code] = await service.generateCodes(1);

      expect(code).not.toBe('AC-222222');
      spy.mockRestore();
    });

    it('strips characters that cannot appear in a code from the prefix', async () => {
      const [code] = await service.generateCodes(1, 'yo u!tube');

      expect(code.startsWith('YOUTUBE-')).toBe(true);
    });

    it('keeps the prefix short enough for a 16-character code', async () => {
      const [code] = await service.generateCodes(1, 'AVERYLONGPREFIXINDEED');

      // Dodo caps discount codes at 16 characters.
      expect(code.length).toBeLessThanOrEqual(16);
    });

    it('falls back to AC when the prefix is entirely unusable', async () => {
      const [code] = await service.generateCodes(1, '!!!');

      expect(code.startsWith('AC-')).toBe(true);
    });

    it('gives up rather than spinning when it cannot find unique codes', async () => {
      // Every possible draw is taken.
      jest.spyOn(Math, 'random').mockReturnValue(0);
      repo.existingCodes.mockResolvedValue(new Set(['AC-222222']));

      await expect(service.generateCodes(2)).rejects.toThrow('Could not generate enough unique codes');
    });
  });

  describe('admin analytics', () => {
    it('builds the overview and clamps the range', async () => {
      repo.list.mockResolvedValue([coupon()]);
      repo.paidCheckoutCount.mockResolvedValueOnce(10).mockResolvedValueOnce(5);
      await expect(service.overview(90)).resolves.toMatchObject({ rangeDays: 90, kpis: { activeCoupons: expect.any(Number) } });
      await expect(service.overview(3)).resolves.toMatchObject({ rangeDays: 30 });
    });

    it('returns detail with customers, totals and activity', async () => {
      repo.redemptionHistory.mockResolvedValue([
        { id: 'r1', user_id: 'u1', plan_id: 'pro', discount_paise: 100, original_amount_paise: 500, final_amount_paise: 400, currency: 'INR', redeemed_at: 'd1' },
        { id: 'r2', user_id: 'u1', plan_id: null, discount_paise: null, original_amount_paise: null, final_amount_paise: null, currency: null, redeemed_at: 'd2' },
        { id: 'r3', user_id: null, plan_id: 'creator', discount_paise: 50, original_amount_paise: 100, final_amount_paise: 50, currency: 'INR', redeemed_at: 'd3' },
      ] as never);
      repo.people.mockResolvedValue({ u1: { email: 'a@b.c', full_name: 'Amy' } });
      repo.activity.mockRejectedValue(new Error('no table'));
      const d = await service.details('c1');
      expect(d.totals).toEqual({ redemptions: 3, uniqueCustomers: 1, discountPaise: 150, revenuePaise: 450 });
      expect(d.redemptions[0]).toMatchObject({ email: 'a@b.c', name: 'Amy', plan: 'pro', currency: 'INR' });
      expect(d.redemptions[1]).toMatchObject({ plan: null, currency: 'INR', finalPaise: 0 });
      expect(d.redemptions[2]).toMatchObject({ email: null, name: null });
      expect(d.activity).toEqual([]);
      expect(d.coupon.display_status).toBeDefined();
    });

    it('404s details for an unknown coupon', async () => {
      repo.findById.mockResolvedValue(null);
      await expect(service.details('nope')).rejects.toThrow('Coupon not found');
    });

    it('logs activity and swallows audit failures', async () => {
      await service.logActivity({ id: 'u', email: 'e' }, 'c1', 'created', null, { a: 1 });
      expect(repo.audit).toHaveBeenCalledWith({ actor_id: 'u', actor_email: 'e', target_id: 'c1', action: 'coupon.created', previous: null, next: { a: 1 } });
      repo.audit.mockRejectedValueOnce(new Error('db'));
      await expect(service.logActivity({ id: null, email: null }, 'c1', 'deleted')).resolves.toBeUndefined();
      repo.audit.mockRejectedValueOnce('plain');
      await expect(service.logActivity({ id: null, email: null }, 'c1', 'deleted')).resolves.toBeUndefined();
    });
  });
});
