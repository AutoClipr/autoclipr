import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ConnectPlatformDto, PublishClipDto, SUPPORTED_PLATFORMS, SuggestCopyDto } from './platform.dto';

describe('SUPPORTED_PLATFORMS', () => {
  it('lists exactly the four supported platform ids', () => {
    expect(SUPPORTED_PLATFORMS).toEqual(['youtube', 'instagram', 'facebook', 'tiktok']);
  });
});

describe('ConnectPlatformDto', () => {
  it.each(SUPPORTED_PLATFORMS)('accepts platform=%s with no account_name', async (platform) => {
    const dto = plainToInstance(ConnectPlatformDto, { platform });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('accepts an optional account_name string', async () => {
    const dto = plainToInstance(ConnectPlatformDto, {
      platform: 'youtube',
      account_name: 'My Channel',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('rejects an unsupported platform value', async () => {
    const dto = plainToInstance(ConnectPlatformDto, { platform: 'twitter' });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('platform');
  });

  it('rejects a missing platform', async () => {
    const dto = plainToInstance(ConnectPlatformDto, {});
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'platform')).toBe(true);
  });

  it('rejects a non-string account_name', async () => {
    const dto = plainToInstance(ConnectPlatformDto, { platform: 'youtube', account_name: 123 });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'account_name')).toBe(true);
  });
});

describe('PublishClipDto', () => {
  it('accepts a valid platforms array with an optional title', async () => {
    const dto = plainToInstance(PublishClipDto, {
      platforms: ['youtube', 'instagram'],
      title: 'My clip',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('accepts a valid platforms array without a title', async () => {
    const dto = plainToInstance(PublishClipDto, { platforms: ['facebook'] });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('rejects an empty platforms array', async () => {
    const dto = plainToInstance(PublishClipDto, { platforms: [] });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'platforms')).toBe(true);
  });

  it('rejects a platforms array containing an unsupported platform', async () => {
    const dto = plainToInstance(PublishClipDto, { platforms: ['youtube', 'twitter'] });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'platforms')).toBe(true);
  });

  it('rejects a missing platforms field', async () => {
    const dto = plainToInstance(PublishClipDto, {});
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'platforms')).toBe(true);
  });

  it('rejects a non-string title', async () => {
    const dto = plainToInstance(PublishClipDto, { platforms: ['youtube'], title: 42 });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'title')).toBe(true);
  });
});

describe('PublishClipDto content', () => {
  const check = (content: unknown) => validate(plainToInstance(PublishClipDto, { platforms: ['youtube'], content }));

  it('accepts valid per-platform content', async () => {
    expect(await check({
      youtube: { title: 'Hi', description: 'd', hashtags: ['AI_clips', 'हिंदी'], privacy: 'unlisted', made_for_kids: false },
      instagram: { caption: 'c', hashtags: ['reels'], cover_offset_ms: 1500 },
    })).toHaveLength(0);
  });

  it('rejects over-long titles, bad hashtags, bad privacy and bad cover offsets', async () => {
    expect((await check({ youtube: { title: 'x'.repeat(101) } })).length).toBeGreaterThan(0);
    expect((await check({ youtube: { title: 'ok', hashtags: ['has space'] } })).length).toBeGreaterThan(0);
    expect((await check({ youtube: { title: 'ok', privacy: 'secret' } })).length).toBeGreaterThan(0);
    expect((await check({ instagram: { caption: 'ok', cover_offset_ms: -1 } })).length).toBeGreaterThan(0);
    expect((await check({ instagram: { caption: 'x'.repeat(2201) } })).length).toBeGreaterThan(0);
  });
});

describe('SuggestCopyDto', () => {
  it('validates platform and action', async () => {
    expect(await validate(plainToInstance(SuggestCopyDto, { platform: 'instagram', action: 'hashtags' }))).toHaveLength(0);
    expect((await validate(plainToInstance(SuggestCopyDto, { platform: 'tiktok', action: 'poem' }))).length).toBe(2);
    expect(await validate(plainToInstance(SuggestCopyDto, { platform: 'facebook', action: 'caption' }))).toHaveLength(0);
  });
});
