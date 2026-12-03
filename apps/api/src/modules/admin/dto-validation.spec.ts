import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as aiCtl from './ai-usage.controller';
import * as affCtl from '../affiliates/affiliates-admin.controller';
import * as campCtl from '../campaigns/custom-campaigns.controller';

/** Classes are module-private; reach them through the decorator metadata on the controller module. */
const dto = (mod: Record<string, unknown>, name: string) => (mod as Record<string, new () => object>)[name];

describe('admin DTO nullable fields', () => {
  it('accepts null for nullable numbers and rejects bad values', async () => {
    const Price = dto(aiCtl, 'PriceDto') ?? (Reflect.getMetadata('design:paramtypes', aiCtl.AiUsageAdminController.prototype, 'savePrice')?.[1] as new () => object);
    expect(await validate(plainToInstance(Price, { model: 'm', provider: 'p', input_per_1m_tokens: null, per_audio_minute: 0.006 }))).toHaveLength(0);
    expect((await validate(plainToInstance(Price, { model: 'm', provider: 'p', output_per_1m_tokens: -1 }))).length).toBeGreaterThan(0);

    const Update = Reflect.getMetadata('design:paramtypes', affCtl.AffiliatesAdminController.prototype, 'update')?.[2] as new () => object;
    expect(await validate(plainToInstance(Update, { channelUrl: null, rateOverride: null }))).toHaveLength(0);
    expect((await validate(plainToInstance(Update, { rateOverride: 95 }))).length).toBeGreaterThan(0);
    const Create = Reflect.getMetadata('design:paramtypes', affCtl.AffiliatesAdminController.prototype, 'create')?.[1] as new () => object;
    expect(await validate(plainToInstance(Create, { email: 'a@b.co', rateOverride: null }))).toHaveLength(0);
    const Tiers = Reflect.getMetadata('design:paramtypes', affCtl.AffiliatesAdminController.prototype, 'saveTiers')?.[1] as new () => object;
    expect(await validate(plainToInstance(Tiers, { tiers: [{ id: 'a', name: 'A', min_conversions: 0, max_conversions: null, rate: 30 }] }))).toHaveLength(0);

    const Save = Reflect.getMetadata('design:paramtypes', campCtl.CustomCampaignsController.prototype, 'create')?.[1] as new () => object;
    expect(await validate(plainToInstance(Save, {
      name: 'n', mode: 'draft', description: null, subject: null, previewText: null, headline: null, body: null, couponId: null, ctaLabel: null, ctaPath: null, sendAt: null, timezone: null,
    }))).toHaveLength(0);
    expect((await validate(plainToInstance(Save, { name: 'n', mode: 'later' }))).length).toBeGreaterThan(0);
  });
});
