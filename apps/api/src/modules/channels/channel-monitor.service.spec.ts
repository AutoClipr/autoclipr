import { HttpException, NotFoundException } from '@nestjs/common';
import {
  ChannelMonitorService,
  channelIdFromUrl,
  handleFromUrl,
  parseIsoDuration,
  parseCompactCount,
  parseUploadsFeed,
} from './channel-monitor.service';
import { deriveStatus } from './detected-videos.repository';
import * as fetchUtil from '../../common/utils/fetch-with-timeout.util';

const UC = 'UC' + 'a'.repeat(22);
const FEED = `<?xml version="1.0"?><feed>
<entry><yt:videoId>vid1</yt:videoId><title>Hello &amp; welcome</title><published>2026-12-01T10:00:00+00:00</published>
<media:group><media:thumbnail url="https://i.ytimg.com/vi/vid1/hq.jpg" width="480"/><media:description>Desc</media:description>
<media:community><media:statistics views="1200"/></media:community></media:group></entry>
<entry><yt:videoId>vid2</yt:videoId><title>Two</title><published>2026-12-02T10:00:00+00:00</published></entry>
<entry><title>no id</title></entry>
</feed>`;

function res(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function channel(over: Record<string, unknown> = {}) {
  return {
    id: 'ch1',
    user_id: 'u1',
    channel_url: 'https://www.youtube.com/@demo',
    channel_name: 'Demo',
    thumbnail_url: null,
    is_trial_channel: true,
    created_at: '2026-01-01',
    monitoring_enabled: true,
    last_synced_at: null,
    websub_expires_at: null,
    youtube_channel_id: null,
    ...over,
  };
}

function setup(env: Record<string, string | undefined> = {}) {
  const channels = {
    listByUser: jest.fn().mockResolvedValue([channel()]),
    findOwned: jest.fn().mockResolvedValue(channel()),
    findById: jest.fn().mockResolvedValue(channel({ youtube_channel_id: UC })),
    update: jest.fn().mockResolvedValue(undefined),
    listDueForSync: jest.fn().mockResolvedValue([]),
    listWebsubDue: jest.fn().mockResolvedValue([]),
  };
  const detected = {
    upsertMany: jest.fn().mockResolvedValue(1),
    markUnavailable: jest.fn().mockResolvedValue(undefined),
    listByUser: jest.fn().mockResolvedValue([]),
    findOwned: jest.fn(),
    linkGeneration: jest.fn().mockResolvedValue(undefined),
    missingDurations: jest.fn().mockResolvedValue([]),
    setDuration: jest.fn().mockResolvedValue(undefined),
    videoStatuses: jest.fn().mockResolvedValue(new Map()),
    clipCounts: jest.fn().mockResolvedValue(new Map()),
  };
  const config = { get: jest.fn((k: string) => env[k]) };
  const svc = new ChannelMonitorService(channels as never, detected as never, config as never);
  return { svc, channels, detected, config };
}

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    user_id: 'u1',
    channel_id: 'ch1',
    youtube_video_id: 'vid1',
    title: 'Alpha talk',
    description: null,
    thumbnail_url: null,
    video_url: 'https://www.youtube.com/watch?v=vid1',
    duration_seconds: 600,
    view_count: 10,
    published_at: '2026-12-01T00:00:00Z',
    detected_at: '2026-12-01T00:00:00Z',
    availability: 'available',
    video_id: null,
    generation_started_at: null,
    created_at: '2026-12-01',
    ...over,
  };
}

let fetchSpy: jest.SpyInstance;
beforeEach(() => {
  fetchSpy = jest.spyOn(fetchUtil, 'fetchWithTimeout');
});
afterEach(() => jest.restoreAllMocks());

describe('parsers', () => {
  it('parses the uploads feed, decoding entities and skipping entries without ids', () => {
    const out = parseUploadsFeed(FEED);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ youtube_video_id: 'vid1', title: 'Hello & welcome', view_count: 1200, description: 'Desc' });
    expect(out[1]).toMatchObject({ thumbnail_url: 'https://i.ytimg.com/vi/vid2/hqdefault.jpg', view_count: null });
  });

  it('parses compact counts', () => {
    expect(parseCompactCount('4.2M')).toBe(4200000);
    expect(parseCompactCount('1,234')).toBe(1234);
    expect(parseCompactCount('12K')).toBe(12000);
    expect(parseCompactCount('1B')).toBe(1e9);
    expect(parseCompactCount('6.71 million')).toBe(6710000);
    expect(parseCompactCount('2.04 thousand')).toBe(2040);
    expect(parseCompactCount('1 billion')).toBe(1e9);
    expect(parseCompactCount('lots')).toBeNull();
    expect(parseCompactCount(undefined)).toBeNull();
  });

  it('reads subscriber/video counts and avatar from the channel page', async () => {
    const { svc, channels } = setup();
    fetchSpy
      .mockResolvedValueOnce(
        res(`"externalId":"${UC}" "simpleText":"1M subscribers" "accessibilityLabel":"397 million subscribers, 877 videos" <meta property="og:image" content="https://yt3.example/a.jpg&amp;s=1">`),
      )
      .mockResolvedValueOnce(res('<feed></feed>'));
    await svc.sync(channel() as never);
    expect(channels.update).toHaveBeenCalledWith(
      'ch1',
      expect.objectContaining({ subscriber_count: 397000000, video_count: 877, thumbnail_url: 'https://yt3.example/a.jpg&s=1' }),
    );
  });

  it('parses ISO durations', () => {
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723);
    expect(parseIsoDuration('P1DT1S')).toBe(86401);
    expect(parseIsoDuration('bogus')).toBeNull();
    expect(parseIsoDuration(undefined)).toBeNull();
  });

  it('extracts channel ids and handles from URLs', () => {
    expect(channelIdFromUrl(`https://www.youtube.com/channel/${UC}`)).toBe(UC);
    expect(channelIdFromUrl('https://www.youtube.com/@x')).toBeNull();
    expect(handleFromUrl('https://www.youtube.com/@MrBeast')).toBe('@MrBeast');
    expect(handleFromUrl('https://www.youtube.com/c/x')).toBeNull();
  });

  it('derives statuses from the linked video', () => {
    expect(deriveStatus({ availability: 'available', video_id: null })).toBe('new');
    expect(deriveStatus({ availability: 'unavailable', video_id: null })).toBe('unavailable');
    expect(deriveStatus({ availability: 'available', video_id: 'v' }, 'ready')).toBe('generated');
    expect(deriveStatus({ availability: 'available', video_id: 'v' }, 'failed')).toBe('failed');
    expect(deriveStatus({ availability: 'available', video_id: 'v' }, 'processing')).toBe('processing');
    expect(deriveStatus({ availability: 'available', video_id: 'v' }, null)).toBe('new');
  });
});

describe('sync without an API key', () => {
  it('scrapes the channel id, reads the feed and stores detections', async () => {
    const { svc, detected, channels } = setup();
    fetchSpy
      .mockResolvedValueOnce(res(`<link rel="canonical" href="https://www.youtube.com/channel/${UC}">`))
      .mockResolvedValueOnce(res(FEED));
    const out = await svc.sync(channel() as never);
    expect(out.youtube_channel_id).toBe(UC);
    expect(out.sync_error).toBeNull();
    expect(detected.upsertMany.mock.calls[0][0]).toHaveLength(2);
    expect(detected.upsertMany.mock.calls[0][0][0]).not.toHaveProperty('duration_seconds');
    expect(channels.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ youtube_channel_id: UC, channel_handle: '@demo' }));
  });

  it('records the error when the channel cannot be resolved', async () => {
    const { svc, channels } = setup();
    fetchSpy.mockResolvedValueOnce(res('<html></html>'));
    const out = await svc.sync(channel() as never);
    expect(out.sync_error).toMatch(/resolve/);
    expect(channels.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ sync_error: expect.any(String) }));
  });

  it('reports a missing channel page and a missing feed', async () => {
    const { svc } = setup();
    fetchSpy.mockResolvedValueOnce(res('', 404));
    expect((await svc.sync(channel() as never)).sync_error).toMatch(/not found/);
    fetchSpy.mockResolvedValueOnce(res('', 500)).mockResolvedValueOnce(res('', 404));
    expect((await svc.sync(channel({ youtube_channel_id: UC }) as never)).sync_error).toMatch(/feed not found/);
    fetchSpy.mockResolvedValueOnce(res('')).mockResolvedValueOnce(res('', 500));
    expect((await svc.sync(channel({ youtube_channel_id: UC }) as never)).sync_error).toMatch(/500/);
    fetchSpy.mockResolvedValueOnce(res('', 500));
    expect((await svc.sync(channel() as never)).sync_error).toMatch(/500/);
  });

  it('dedupes concurrent syncs of one channel', async () => {
    const { svc } = setup();
    fetchSpy.mockResolvedValue(res(FEED));
    const a = svc.sync(channel({ youtube_channel_id: UC }) as never);
    const b = svc.sync(channel({ youtube_channel_id: UC }) as never);
    expect(a).toBe(b);
    await a;
  });
});

describe('sync with an API key', () => {
  it('uses the Data API for channel stats and video details, marking gone/upcoming videos', async () => {
    const { svc, detected, channels } = setup({ YOUTUBE_API_KEY: 'k' });
    fetchSpy
      .mockResolvedValueOnce(
        res({
          items: [
            {
              id: UC,
              snippet: { customUrl: '@demo', thumbnails: { medium: { url: 'm.jpg' } } },
              statistics: { subscriberCount: '500', videoCount: '40' },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(res(FEED + '<entry><yt:videoId>vid3</yt:videoId></entry>'))
      .mockResolvedValueOnce(
        res({
          items: [
            { id: 'vid1', contentDetails: { duration: 'PT10M' }, statistics: { viewCount: '99' } },
            { id: 'vid3', snippet: { liveBroadcastContent: 'upcoming' } },
          ],
        }),
      );
    await svc.sync(channel() as never);
    const rows = detected.upsertMany.mock.calls[0][0];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ duration_seconds: 600, view_count: 99 });
    expect(detected.markUnavailable).toHaveBeenCalledWith('u1', ['vid2']);
    expect(channels.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ subscriber_count: 500, video_count: 40, thumbnail_url: 'm.jpg' }));
  });

  it('falls back to scraping on quota errors and tolerates failing detail calls', async () => {
    const { svc, detected } = setup({ YOUTUBE_API_KEY: 'k' });
    fetchSpy
      .mockResolvedValueOnce(res({}, 403))
      .mockResolvedValueOnce(res(`"externalId":"${UC}"`))
      .mockResolvedValueOnce(res(FEED))
      .mockResolvedValueOnce(res({}, 500));
    await svc.sync(channel() as never);
    expect(detected.upsertMany.mock.calls[0][0]).toHaveLength(2);
  });

  it('handles hidden subscriber counts, empty results and thrown detail calls', async () => {
    const { svc, channels } = setup({ YOUTUBE_API_KEY: 'k' });
    fetchSpy
      .mockResolvedValueOnce(res({ items: [{ id: UC, statistics: { hiddenSubscriberCount: true } }] }))
      .mockResolvedValueOnce(res(FEED))
      .mockRejectedValueOnce(new Error('boom'));
    await svc.sync(channel({ youtube_channel_id: UC }) as never);
    expect(channels.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ subscriber_count: null, video_count: null }));

    fetchSpy.mockResolvedValueOnce(res({ items: [] })).mockResolvedValueOnce(res(`"channelId":"${UC}"`)).mockResolvedValueOnce(res('<feed></feed>'));
    const out = await svc.sync(channel() as never);
    expect(out.youtube_channel_id).toBe(UC);
  });

  it('skips the channels lookup when there is neither id nor handle', async () => {
    const { svc } = setup({ YOUTUBE_API_KEY: 'k' });
    fetchSpy.mockResolvedValueOnce(res(`"channelId":"${UC}"`)).mockResolvedValueOnce(res('<feed></feed>'));
    const out = await svc.sync(channel({ channel_url: 'https://www.youtube.com/c/legacy' }) as never);
    expect(out.youtube_channel_id).toBe(UC);
  });
});

describe('manual refresh', () => {
  it('throws for unknown channels and rate-limits recent syncs', async () => {
    const { svc, channels } = setup();
    channels.findOwned.mockResolvedValueOnce(null);
    await expect(svc.syncOwned('u1', 'x')).rejects.toBeInstanceOf(NotFoundException);
    channels.findOwned.mockResolvedValueOnce(channel({ last_synced_at: new Date().toISOString() }));
    await expect(svc.syncOwned('u1', 'ch1')).rejects.toBeInstanceOf(HttpException);
  });

  it('syncs an owned channel and all channels, skipping fresh ones', async () => {
    const { svc, channels } = setup();
    fetchSpy.mockResolvedValue(res(FEED));
    channels.findOwned.mockResolvedValueOnce(channel({ youtube_channel_id: UC }));
    await expect(svc.syncOwned('u1', 'ch1')).resolves.toMatchObject({ id: 'ch1' });
    channels.listByUser.mockResolvedValueOnce([
      channel({ youtube_channel_id: UC }),
      channel({ id: 'ch2', last_synced_at: new Date().toISOString() }),
    ]);
    await expect(svc.syncAllOwned('u1')).resolves.toEqual({ synced: 1 });
  });
});

describe('monitoring + websub', () => {
  const PUBLIC = { apiPublicUrl: 'https://api.example.com/' };

  it('only builds a callback for a public https API', () => {
    expect(setup().svc.websubCallback('a')).toBeNull();
    expect(setup({ apiPublicUrl: 'https://localhost:8080' }).svc.websubCallback('a')).toBeNull();
    expect(setup(PUBLIC).svc.websubCallback('a')).toBe('https://api.example.com/api/v1/channels/websub/a');
  });

  it('subscribes after a sync when push is available', async () => {
    const { svc } = setup(PUBLIC);
    fetchSpy.mockResolvedValueOnce(res(FEED)).mockResolvedValueOnce(res('', 202));
    await svc.sync(channel({ youtube_channel_id: UC }) as never);
    await new Promise((r) => setImmediate(r));
    expect(fetchSpy).toHaveBeenLastCalledWith('https://pubsubhubbub.appspot.com/subscribe', expect.objectContaining({ method: 'POST' }));
  });

  it('rejects hub errors and no-ops without a callback', async () => {
    const { svc } = setup(PUBLIC);
    fetchSpy.mockResolvedValueOnce(res('', 500));
    await expect(svc.subscribe(channel({ youtube_channel_id: UC }) as never)).rejects.toThrow(/WebSub/);
    await expect(setup().svc.unsubscribe(channel({ youtube_channel_id: UC }) as never)).resolves.toBeUndefined();
  });

  it('toggles monitoring', async () => {
    const { svc, channels } = setup(PUBLIC);
    fetchSpy.mockResolvedValue(res('', 202));
    const off = await svc.setMonitoring('u1', 'ch1', false);
    expect(off.monitoring_enabled).toBe(false);
    expect(channels.update).toHaveBeenCalledWith('ch1', { monitoring_enabled: false, websub_expires_at: null });
    const on = await svc.setMonitoring('u1', 'ch1', true);
    expect(on.monitoring_enabled).toBe(true);
    channels.findOwned.mockResolvedValueOnce(null);
    await expect(svc.setMonitoring('u1', 'x', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.stopMonitoring(channel() as never)).resolves.toBeUndefined();
  });

  it('verifies hub challenges', async () => {
    const { svc, channels } = setup();
    const topic = `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${UC}`;
    expect(await svc.verifyWebsub('ch1', {})).toBeNull();
    expect(await svc.verifyWebsub('ch1', { 'hub.challenge': 'c', 'hub.mode': 'subscribe', 'hub.topic': topic, 'hub.lease_seconds': '100' })).toBe('c');
    expect(channels.update).toHaveBeenCalledWith('ch1', { websub_expires_at: expect.any(String) });
    expect(await svc.verifyWebsub('ch1', { 'hub.challenge': 'c', 'hub.mode': 'subscribe', 'hub.topic': 'other' })).toBeNull();
    expect(await svc.verifyWebsub('ch1', { 'hub.challenge': 'c', 'hub.mode': 'unsubscribe' })).toBeNull();
    channels.findById.mockResolvedValueOnce(null);
    expect(await svc.verifyWebsub('ch1', { 'hub.challenge': 'c', 'hub.mode': 'unsubscribe' })).toBe('c');
    channels.findById.mockResolvedValueOnce(null);
    expect(await svc.verifyWebsub('ch1', { 'hub.challenge': 'c', 'hub.mode': 'subscribe' })).toBeNull();
  });

  it('push notifications trigger a rate-limited sync', async () => {
    const { svc, channels } = setup();
    const spy = jest.spyOn(svc, 'sync').mockResolvedValue(channel() as never);
    await svc.onWebsubNotify('ch1');
    expect(spy).toHaveBeenCalledTimes(1);
    channels.findById.mockResolvedValueOnce(channel({ last_synced_at: new Date().toISOString() }));
    await svc.onWebsubNotify('ch1');
    channels.findById.mockResolvedValueOnce(channel({ monitoring_enabled: false }));
    await svc.onWebsubNotify('ch1');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('crons', () => {
  it('polls due channels and survives errors', async () => {
    const { svc, channels } = setup();
    const spy = jest.spyOn(svc, 'sync').mockResolvedValue(channel() as never);
    channels.listDueForSync.mockResolvedValueOnce([channel(), channel({ id: 'ch2' })]);
    expect(await svc.pollDueChannels()).toBe(2);
    expect(spy).toHaveBeenCalledTimes(2);
    channels.listDueForSync.mockRejectedValueOnce(new Error('db'));
    expect(await svc.pollDueChannels()).toBe(0);
  });

  it('renews websub leases only when push is available', async () => {
    expect(await setup().svc.renewWebsub()).toBe(0);
    const { svc, channels } = setup({ apiPublicUrl: 'https://api.example.com' });
    fetchSpy.mockResolvedValue(res('', 202));
    channels.listWebsubDue.mockResolvedValueOnce([channel({ youtube_channel_id: UC })]);
    expect(await svc.renewWebsub()).toBe(1);
    channels.listWebsubDue.mockRejectedValueOnce(new Error('db'));
    expect(await svc.renewWebsub()).toBe(0);
  });
});

describe('read models', () => {
  it('lists with status counts, filters, search, sort and paging', async () => {
    const { svc, detected, channels } = setup();
    channels.listByUser.mockResolvedValue([channel({ thumbnail_url: 't.jpg' })]);
    detected.listByUser.mockResolvedValue([
      row(),
      row({ id: 'd2', title: 'Beta', video_id: 'v2', published_at: '2026-12-03T00:00:00Z' }),
      row({ id: 'd3', title: null, availability: 'unavailable', published_at: null, detected_at: '2026-11-01T00:00:00Z', channel_id: 'gone' }),
    ]);
    detected.videoStatuses.mockResolvedValue(new Map([['v2', 'ready']]));
    detected.clipCounts.mockResolvedValue(new Map([['v2', 4]]));

    const all = await svc.listDetected('u1', {});
    expect(all.counts).toMatchObject({ all: 3, new: 1, generated: 1, unavailable: 1 });
    expect(all.items[0].id).toBe('d2');
    expect(all.items[0]).toMatchObject({ clip_count: 4, channel_name: 'Demo', channel_thumbnail_url: 't.jpg' });

    expect((await svc.listDetected('u1', { status: 'generated' })).items.map((v) => v.id)).toEqual(['d2']);
    expect((await svc.listDetected('u1', { q: 'alp' })).items.map((v) => v.id)).toEqual(['d1']);
    expect((await svc.listDetected('u1', { channel_id: 'gone', status: 'all' })).items[0].channel_name).toBeNull();
    const oldest = await svc.listDetected('u1', { sort: 'oldest', page: 2, page_size: 1 });
    expect(oldest.items.map((v) => v.id)).toEqual(['d1']);

    const ov = await svc.overview('u1');
    expect(ov).toMatchObject({ connected_channels: 1, detected_videos: 2, clips_generated: 4, awaiting_generation: 1, push_enabled: false });
  });

  it('reports the latest sync time in the overview', async () => {
    const { svc, channels } = setup();
    channels.listByUser.mockResolvedValue([channel({ last_synced_at: '2026-12-01' }), channel({ id: 'b', last_synced_at: '2026-12-02', monitoring_enabled: false })]);
    expect(await svc.overview('u1')).toMatchObject({ last_synced_at: '2026-12-02', monitored_channels: 1 });
  });

  it('gets one detection and guards generation', async () => {
    const { svc, detected, channels } = setup();
    detected.findOwned.mockResolvedValueOnce(null);
    await expect(svc.getDetected('u1', 'x')).rejects.toBeInstanceOf(NotFoundException);

    detected.findOwned.mockResolvedValueOnce(row());
    channels.findOwned.mockResolvedValueOnce(null);
    await expect(svc.assertCanGenerate('u1', 'd1')).resolves.toMatchObject({ id: 'd1', channel_name: null });

    detected.findOwned.mockResolvedValueOnce(row({ video_id: 'v' }));
    detected.videoStatuses.mockResolvedValueOnce(new Map([['v', 'processing']]));
    await expect(svc.assertCanGenerate('u1', 'd1')).rejects.toMatchObject({ status: 409 });

    detected.findOwned.mockResolvedValueOnce(row({ availability: 'unavailable' }));
    await expect(svc.assertCanGenerate('u1', 'd1')).rejects.toMatchObject({ status: 410 });

    await svc.linkGeneration('u1', 'd1', 'v9');
    expect(detected.linkGeneration).toHaveBeenCalledWith('u1', 'd1', 'v9');
  });
});

describe('durations without an API key', () => {
  it('scrapes missing durations during sync', async () => {
    const { svc, detected } = setup();
    detected.missingDurations.mockResolvedValueOnce(['vid1', 'vid2']);
    fetchSpy
      .mockResolvedValueOnce(res(''))
      .mockResolvedValueOnce(res(FEED))
      .mockResolvedValueOnce(res('"lengthSeconds":"640"'))
      .mockResolvedValueOnce(res('nothing'));
    await svc.sync(channel({ youtube_channel_id: UC }) as never);
    expect(detected.setDuration).toHaveBeenCalledTimes(1);
    expect(detected.setDuration).toHaveBeenCalledWith('u1', 'vid1', 640);
  });

  it('scrapeDuration handles errors and bad pages', async () => {
    const { svc } = setup();
    fetchSpy.mockResolvedValueOnce(res('', 500));
    expect(await svc.scrapeDuration('x')).toBeNull();
    fetchSpy.mockRejectedValueOnce(new Error('net'));
    expect(await svc.scrapeDuration('x')).toBeNull();
    fetchSpy.mockResolvedValueOnce(res('"lengthSeconds":"0"'));
    expect(await svc.scrapeDuration('x')).toBeNull();
  });

  it('getDetected backfills a missing duration', async () => {
    const { svc, detected } = setup();
    detected.findOwned.mockResolvedValueOnce(row({ duration_seconds: null }));
    detected.setDuration.mockRejectedValueOnce(new Error('db'));
    fetchSpy.mockResolvedValueOnce(res('"lengthSeconds":"900" "qualityLabel":"720p" "qualityLabel":"1440p60"'));
    const got = await svc.getDetected('u1', 'd1');
    expect(got.duration_seconds).toBe(900);
    expect(got.max_quality).toBe('1440p');
    detected.findOwned.mockResolvedValueOnce(row({ duration_seconds: null }));
    fetchSpy.mockResolvedValueOnce(res('', 404));
    expect((await svc.getDetected('u1', 'd1')).duration_seconds).toBeNull();
  });
});
