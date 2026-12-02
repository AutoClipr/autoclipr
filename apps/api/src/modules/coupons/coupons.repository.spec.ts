import { Test } from '@nestjs/testing';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { CouponsRepository } from './coupons.repository';
import {
  createMockSupabaseClient,
  mockQueryBuilder,
  mockSupabaseAdminService,
} from '../../test-utils/supabase-mock';

describe('CouponsRepository', () => {
  let repo: CouponsRepository;
  let client: ReturnType<typeof createMockSupabaseClient>;

  beforeEach(async () => {
    client = createMockSupabaseClient();

    const moduleRef = await Test.createTestingModule({
      providers: [
        CouponsRepository,
        { provide: SupabaseAdminService, useValue: mockSupabaseAdminService(client) },
      ],
    }).compile();

    repo = moduleRef.get(CouponsRepository);
  });

  describe('findByCode', () => {
    it('matches case-insensitively and trims the input', async () => {
      const builder = mockQueryBuilder({ data: { id: 'c1', code: 'CREATOR20' }, error: null });
      client.from.mockReturnValue(builder);

      const result = await repo.findByCode('  creator20  ');

      // ilike, not eq: a user typing lowercase must find the same row the
      // unique index on upper(code) protects.
      expect(builder.ilike).toHaveBeenCalledWith('code', 'creator20');
      expect(result).toEqual({ id: 'c1', code: 'CREATOR20' });
    });

    it('returns null when nothing matches', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));

      await expect(repo.findByCode('NOPE')).resolves.toBeNull();
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'boom' } }));

      await expect(repo.findByCode('X')).rejects.toThrow('boom');
    });
  });

  describe('findById', () => {
    it('returns the coupon', async () => {
      const builder = mockQueryBuilder({ data: { id: 'c1' }, error: null });
      client.from.mockReturnValue(builder);

      await expect(repo.findById('c1')).resolves.toEqual({ id: 'c1' });
      expect(builder.eq).toHaveBeenCalledWith('id', 'c1');
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'nope' } }));

      await expect(repo.findById('c1')).rejects.toThrow('nope');
    });
  });

  describe('list', () => {
    it('returns newest first', async () => {
      const builder = mockQueryBuilder({ data: [{ id: 'c1' }], error: null });
      client.from.mockReturnValue(builder);

      await expect(repo.list()).resolves.toEqual([{ id: 'c1' }]);
      expect(builder.order).toHaveBeenCalledWith('created_at', { ascending: false });
    });

    it('returns an empty array when there are none', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));

      await expect(repo.list()).resolves.toEqual([]);
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'bad' } }));

      await expect(repo.list()).rejects.toThrow('bad');
    });
  });

  describe('findFeatured', () => {
    it('only considers active public coupons inside their window', async () => {
      const builder = mockQueryBuilder({ data: [{ id: 'c1', max_uses: null, used_count: 0 }], error: null });
      client.from.mockReturnValue(builder);

      await repo.findFeatured();

      expect(builder.eq).toHaveBeenCalledWith('status', 'active');
      // Private codes are handed out deliberately and must never be broadcast.
      expect(builder.eq).toHaveBeenCalledWith('visibility', 'public');
      expect(builder.order).toHaveBeenCalledWith('value', { ascending: false });
    });

    it('skips an exhausted coupon and takes the next usable one', async () => {
      client.from.mockReturnValue(
        mockQueryBuilder({
          data: [
            { id: 'spent', max_uses: 100, used_count: 100 },
            { id: 'usable', max_uses: 100, used_count: 4 },
          ],
          error: null,
        }),
      );

      const result = await repo.findFeatured();

      // Advertising a code that would be rejected at checkout is worse than
      // showing nothing.
      expect(result?.id).toBe('usable');
    });

    it('accepts an uncapped coupon', async () => {
      client.from.mockReturnValue(
        mockQueryBuilder({ data: [{ id: 'c1', max_uses: null, used_count: 9999 }], error: null }),
      );

      await expect(repo.findFeatured()).resolves.toMatchObject({ id: 'c1' });
    });

    it('returns null when every candidate is exhausted', async () => {
      client.from.mockReturnValue(
        mockQueryBuilder({ data: [{ id: 'spent', max_uses: 5, used_count: 5 }], error: null }),
      );

      await expect(repo.findFeatured()).resolves.toBeNull();
    });

    it('returns null when there are no candidates', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));

      await expect(repo.findFeatured()).resolves.toBeNull();
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'boom' } }));

      await expect(repo.findFeatured()).rejects.toThrow('boom');
    });
  });

  describe('create', () => {
    it('inserts and returns the row', async () => {
      const builder = mockQueryBuilder({ data: { id: 'c1', code: 'X' }, error: null });
      client.from.mockReturnValue(builder);

      await expect(repo.create({ code: 'X' })).resolves.toEqual({ id: 'c1', code: 'X' });
      expect(builder.insert).toHaveBeenCalledWith({ code: 'X' });
    });

    it('throws on a failed insert', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'dupe' } }));

      await expect(repo.create({ code: 'X' })).rejects.toThrow('dupe');
    });
  });

  describe('update', () => {
    it('stamps updated_at alongside the patch', async () => {
      const builder = mockQueryBuilder({ data: { id: 'c1' }, error: null });
      client.from.mockReturnValue(builder);

      await repo.update('c1', { status: 'paused' });

      expect(builder.update).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'paused', updated_at: expect.any(String) }),
      );
      expect(builder.eq).toHaveBeenCalledWith('id', 'c1');
    });

    it('throws on a failed update', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'locked' } }));

      await expect(repo.update('c1', { status: 'paused' })).rejects.toThrow('locked');
    });
  });

  describe('delete', () => {
    it('deletes by id', async () => {
      const builder = mockQueryBuilder({ data: null, error: null });
      client.from.mockReturnValue(builder);

      await repo.delete('c1');

      expect(builder.delete).toHaveBeenCalled();
      expect(builder.eq).toHaveBeenCalledWith('id', 'c1');
    });

    it('throws on a failed delete', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'fk' } }));

      await expect(repo.delete('c1')).rejects.toThrow('fk');
    });
  });

  describe('countUserRedemptions', () => {
    it('counts this user against this coupon', async () => {
      const builder = mockQueryBuilder({ count: 2 });
      client.from.mockReturnValue(builder);

      await expect(repo.countUserRedemptions('c1', 'u1')).resolves.toBe(2);
      expect(builder.eq).toHaveBeenCalledWith('coupon_id', 'c1');
      expect(builder.eq).toHaveBeenCalledWith('user_id', 'u1');
    });

    it('treats a null count as zero', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ count: null }));

      await expect(repo.countUserRedemptions('c1', 'u1')).resolves.toBe(0);
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ count: null, error: { message: 'x' } }));

      await expect(repo.countUserRedemptions('c1', 'u1')).rejects.toThrow('x');
    });
  });

  describe('redeemAtomic', () => {
    it('calls the RPC rather than reading then writing', async () => {
      client.rpc.mockResolvedValue({ data: 11, error: null });

      await expect(repo.redeemAtomic('c1', 'u1', 'creator', 5000)).resolves.toBe(11);

      // A read-then-write here is the exact race that let users overspend
      // credits; the RPC serialises concurrent claims.
      expect(client.rpc).toHaveBeenCalledWith('redeem_coupon_atomic', {
        p_coupon_id: 'c1',
        p_user_id: 'u1',
        p_plan_id: 'creator',
        p_discount_paise: 5000,
      });
    });

    it('returns null when the claim is refused', async () => {
      client.rpc.mockResolvedValue({ data: null, error: null });

      await expect(repo.redeemAtomic('c1', 'u1', 'creator', 0)).resolves.toBeNull();
    });

    it('throws when the RPC errors', async () => {
      client.rpc.mockResolvedValue({ data: null, error: { message: 'rpc down' } });

      await expect(repo.redeemAtomic('c1', 'u1', 'creator', 0)).rejects.toThrow('rpc down');
    });
  });

  describe('listRedemptions', () => {
    it('returns newest first, capped', async () => {
      const builder = mockQueryBuilder({ data: [{ id: 'r1' }], error: null });
      client.from.mockReturnValue(builder);

      await expect(repo.listRedemptions('c1', 25)).resolves.toEqual([{ id: 'r1' }]);
      expect(builder.order).toHaveBeenCalledWith('redeemed_at', { ascending: false });
      expect(builder.limit).toHaveBeenCalledWith(25);
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'bad' } }));

      await expect(repo.listRedemptions('c1')).rejects.toThrow('bad');
    });
  });

  describe('getRedemptionSummary', () => {
    it('totals the discount given', async () => {
      client.from.mockReturnValue(
        mockQueryBuilder({
          data: [{ discount_paise: 1000 }, { discount_paise: 2500 }, { discount_paise: null }],
          error: null,
        }),
      );

      await expect(repo.getRedemptionSummary('c1')).resolves.toEqual({
        redemptions: 3,
        discountPaise: 3500,
      });
    });

    it('returns zeroes when there are no redemptions', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));

      await expect(repo.getRedemptionSummary('c1')).resolves.toEqual({
        redemptions: 0,
        discountPaise: 0,
      });
    });

    it('throws on a query error', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'bad' } }));

      await expect(repo.getRedemptionSummary('c1')).rejects.toThrow('bad');
    });
  });

  describe('admin analytics queries', () => {
    it('maps redemptions since a date', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: [{ coupon_id: 'c', user_id: null, plan_id: null, discount_paise: '10', original_amount_paise: null, final_amount_paise: 5, redeemed_at: 't' }], error: null }));
      await expect(repo.redemptionsSince('2026-01-01')).resolves.toEqual([{ couponId: 'c', userId: null, planId: null, discountPaise: 10, originalPaise: 0, finalPaise: 5, at: 't' }]);
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));
      await expect(repo.redemptionsSince('x')).resolves.toEqual([]);
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'boom' } }));
      await expect(repo.redemptionsSince('x')).rejects.toThrow('boom');
    });

    it('counts paid checkouts', async () => {
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null, count: 7 } as never));
      await expect(repo.paidCheckoutCount('a', 'b')).resolves.toBe(7);
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null } as never));
      await expect(repo.paidCheckoutCount('a', 'b')).resolves.toBe(0);
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'boom' } }));
      await expect(repo.paidCheckoutCount('a', 'b')).rejects.toThrow('boom');
    });

    it('loads people, history, audit and activity', async () => {
      await expect(repo.people([])).resolves.toEqual({});
      client.from.mockReturnValue(mockQueryBuilder({ data: [{ id: 'u', email: null, full_name: 'N' }], error: null }));
      await expect(repo.people(['u', 'u'])).resolves.toEqual({ u: { email: null, full_name: 'N' } });
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: null }));
      await expect(repo.people(['u'])).resolves.toEqual({});
      await expect(repo.redemptionHistory('c')).resolves.toEqual([]);
      await expect(repo.activity('c')).resolves.toEqual([]);
      await expect(repo.audit({ actor_id: null, actor_email: null, target_id: 'c', action: 'coupon.x' })).resolves.toBeUndefined();
      client.from.mockReturnValue(mockQueryBuilder({ data: null, error: { message: 'bad' } }));
      await expect(repo.people(['u'])).rejects.toThrow('bad');
      await expect(repo.redemptionHistory('c')).rejects.toThrow('bad');
      await expect(repo.activity('c')).rejects.toThrow('bad');
      await expect(repo.audit({ actor_id: null, actor_email: null, target_id: 'c', action: 'coupon.x', previous: 1, next: 2 })).rejects.toThrow('bad');
    });
  });
});
