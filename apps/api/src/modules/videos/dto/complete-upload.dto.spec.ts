import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CompleteUploadDto } from './complete-upload.dto';
import { ImportUrlDto } from './import-url.dto';

const check = (body: object) => validate(plainToInstance(CompleteUploadDto, body));

describe('CompleteUploadDto', () => {
  it('accepts an empty body', async () => {
    expect(await check({})).toHaveLength(0);
  });

  it('accepts valid options', async () => {
    expect(
      await check({
        clip_count: 10,
        durations: [15, 30],
        caption_style: 'emoji',
        caption_language: 'es',
        platforms: ['tiktok'],
        export_quality: 'full_hd',
      }),
    ).toHaveLength(0);
  });

  it('rejects out-of-range or unknown values', async () => {
    const errors = await check({ clip_count: 50, caption_style: 'not-a-style', export_quality: '8k' });
    expect(errors.map((e) => e.property).sort()).toEqual(['caption_style', 'clip_count', 'export_quality']);
  });

  it.each(['marker', 'typewriter', 'punch', 'lime', 'neon', 'sticker', 'comic', 'retro', 'editorial', 'handwritten', 'minimal'])(
    'accepts the %s caption style',
    async (caption_style) => {
      expect(await check({ caption_style })).toHaveLength(0);
    },
  );
});

describe('moments_to_include', () => {
  it.each([CompleteUploadDto, ImportUrlDto])('trims, treats blank as absent and caps at 500 (%p)', async (Dto) => {
    const base = Dto === ImportUrlDto ? { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } : {};
    const t = (v: unknown) => plainToInstance(Dto as never, { ...base, moments_to_include: v }) as { moments_to_include?: string };
    expect(t('  playoffs talk  ').moments_to_include).toBe('playoffs talk');
    expect(t('   ').moments_to_include).toBeUndefined();
    expect(await validate(t('   ') as object)).toHaveLength(0);
    expect(await validate(t('a'.repeat(500)) as object)).toHaveLength(0);
    expect((await validate(t('a'.repeat(501)) as object)).map((e) => e.property)).toEqual(['moments_to_include']);
    expect((await validate(t(5) as object)).map((e) => e.property)).toEqual(['moments_to_include']);
  });
});

it('accepts caption_style none (captions off)', async () => {
  expect(await check({ caption_style: 'none' })).toHaveLength(0);
});
