import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ClipCopyService, parseSuggestion, subtitlesToText } from './clip-copy.service';

describe('subtitlesToText', () => {
  it('strips numbering, timings, tags and WEBVTT headers', () => {
    expect(subtitlesToText('WEBVTT\n\n1\n00:00:01,000 --> 00:00:02,000\n<b>Hello</b>\n\n2\n00:00:02,000 --> 00:00:03,000\nworld  again\n')).toBe('Hello world again');
  });
});

describe('parseSuggestion', () => {
  it('reads text and cleans hashtags, tolerating fences', () => {
    expect(parseSuggestion('```json\n{"text":" Hi ","hashtags":["#AI Clips","ai_clips","ai_clips",""]}\n```', 'title')).toEqual({ text: 'Hi', hashtags: ['AIClips', 'ai_clips'] });
  });
  it('returns only hashtags for the hashtags action', () => {
    expect(parseSuggestion('{"text":"x","hashtags":["a"]}', 'hashtags')).toEqual({ hashtags: ['a'] });
  });
  it('handles invalid JSON, missing JSON and non-string text', () => {
    expect(parseSuggestion('{bad', 'title')).toEqual({ text: '' });
    expect(parseSuggestion('nothing', 'caption')).toEqual({ text: '' });
    expect(parseSuggestion('{"text":5}', 'caption')).toEqual({ text: '' });
  });
});

describe('ClipCopyService', () => {
  const make = (o: { configured?: boolean; reply?: string | Error; clip?: unknown; video?: unknown; signed?: string | null; fetchText?: string | null } = {}) => {
    const llm = {
      isConfigured: o.configured ?? true,
      chat: jest.fn(async () => {
        if (o.reply instanceof Error) throw o.reply;
        return o.reply ?? '{"text":"A great title","hashtags":["ai"]}';
      }),
    };
    const clipsRepo = { getById: jest.fn(async () => ('clip' in o ? o.clip : { id: 'c', title: 'Clip', video_id: 'v', subtitle_url: 'clips/s.srt' })) };
    const videosRepo = { getById: jest.fn(async () => ('video' in o ? o.video : { title: 'Video', analysis: { transcript_preview: 'preview text' } })) };
    const storage = { signedUrlFor: jest.fn(async () => ('signed' in o ? o.signed : 'https://signed/s.srt')) };
    const config = { get: jest.fn(() => undefined) };
    const svc = new ClipCopyService(llm as never, clipsRepo as never, videosRepo as never, storage as never, config as never);
    return { svc, llm, storage };
  };
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('grounds the prompt in the clip subtitles', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => '1\n00:00:01,000 --> 00:00:02,000\nWe grew fast\n' })) as never;
    const { svc, llm } = make();
    await expect(svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).resolves.toEqual({ text: 'A great title', hashtags: ['ai'] });
    const prompt = (llm.chat.mock.calls[0] as unknown as [{ content: string }[]])[0][1].content;
    expect(prompt).toContain('We grew fast');
    expect(prompt).toContain('under 100 characters');
  });

  it('falls back to the video transcript preview, and to titles only', async () => {
    global.fetch = jest.fn(async () => ({ ok: false })) as never;
    const a = make();
    await a.svc.suggest('u', 'c', { platform: 'instagram', action: 'caption' });
    expect((a.llm.chat.mock.calls[0] as unknown as [{ content: string }[]])[0][1].content).toContain('preview text');
    const b = make({ signed: null, video: null, clip: { id: 'c', title: 'T', video_id: null, subtitle_url: null } });
    await b.svc.suggest('u', 'c', { platform: 'youtube', action: 'caption', current: 'mine' });
    const p = (b.llm.chat.mock.calls[0] as unknown as [{ content: string }[]])[0][1].content;
    expect(p).toContain('No transcript is available');
    expect(p).toContain('CURRENT text: mine');
    global.fetch = jest.fn(async () => {
      throw new Error('net');
    }) as never;
    const c = make({ video: { analysis: null } });
    await expect(c.svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).resolves.toBeTruthy();
  });

  it('trims text to the platform limit', async () => {
    global.fetch = jest.fn(async () => ({ ok: false })) as never;
    const { svc } = make({ reply: JSON.stringify({ text: 'x'.repeat(300) }) });
    await expect(svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).resolves.toEqual({ text: 'x'.repeat(100) });
  });

  it('rejects when unconfigured, missing clip, empty rewrite, provider errors or empty replies', async () => {
    global.fetch = jest.fn(async () => ({ ok: false })) as never;
    await expect(make({ configured: false }).svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(make().svc.suggest('u', 'c', { platform: 'youtube', action: 'casual', current: '  ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(make({ clip: null }).svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(make({ reply: new Error('down') }).svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).rejects.toThrow('AI writing failed');
    await expect(make({ reply: 'not json' }).svc.suggest('u', 'c', { platform: 'youtube', action: 'title' })).rejects.toThrow('nothing usable');
    await expect(make({ reply: 'x' }).svc.suggest('u', 'c', { platform: 'youtube', action: 'hashtags' })).rejects.toThrow('nothing usable');
    const s = make({ reply: '{"hashtags":["a"]}' });
    await expect(s.svc.suggest('u', 'c', { platform: 'instagram', action: 'engaging', current: 'text' })).resolves.toEqual({ text: '', hashtags: ['a'] });
  });
});
