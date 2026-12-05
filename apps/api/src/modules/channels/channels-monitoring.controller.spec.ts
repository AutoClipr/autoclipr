import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';

describe('ChannelsController monitoring endpoints', () => {
  const monitor = {
    overview: jest.fn().mockResolvedValue({ connected_channels: 1 }),
    listDetected: jest.fn().mockResolvedValue({ items: [] }),
    getDetected: jest.fn().mockResolvedValue({ id: 'd' }),
    syncAllOwned: jest.fn().mockResolvedValue({ synced: 1 }),
    syncOwned: jest.fn().mockResolvedValue({ id: 'c' }),
    setMonitoring: jest.fn().mockResolvedValue({ id: 'c' }),
    verifyWebsub: jest.fn(),
    onWebsubNotify: jest.fn().mockResolvedValue(undefined),
  };
  const user = { sub: 'u1' } as never;
  const controller = new ChannelsController({} as ChannelsService, monitor as never);

  it('delegates reads and actions', async () => {
    expect((await controller.overview(user)).data).toEqual({ connected_channels: 1 });
    await controller.videos(user, 'new', 'c', 'q', 'oldest', '2', '6');
    expect(monitor.listDetected).toHaveBeenCalledWith('u1', { status: 'new', channel_id: 'c', q: 'q', sort: 'oldest', page: 2, page_size: 6 });
    await controller.videos(user);
    expect(monitor.listDetected).toHaveBeenLastCalledWith('u1', expect.objectContaining({ page: 1, page_size: 12 }));
    expect((await controller.video(user, 'd')).data).toEqual({ id: 'd' });
    expect((await controller.syncAll(user)).data).toEqual({ synced: 1 });
    expect((await controller.syncOne(user, 'c')).data).toEqual({ id: 'c' });
    await controller.monitoring(user, 'c', { enabled: false });
    expect(monitor.setMonitoring).toHaveBeenCalledWith('u1', 'c', false);
    await controller.websubNotify('c');
    expect(monitor.onWebsubNotify).toHaveBeenCalledWith('c');
  });

  it('echoes the hub challenge or 404s', async () => {
    const res = { status: jest.fn().mockReturnThis(), type: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
    monitor.verifyWebsub.mockResolvedValueOnce('abc');
    await controller.websubVerify('c', {}, res as never);
    expect(res.send).toHaveBeenCalledWith('abc');
    monitor.verifyWebsub.mockResolvedValueOnce(null);
    await controller.websubVerify('c', {}, res as never);
    expect(res.status).toHaveBeenLastCalledWith(404);
  });
});

describe('ChannelsController suggest', () => {
  it('returns [] for blank input and delegates otherwise', async () => {
    const service = { suggest: jest.fn().mockResolvedValue([{ channel_name: 'A' }]) };
    const c = new ChannelsController(service as never, {} as never);
    expect((await c.suggest('  ')).data).toEqual([]);
    expect((await c.suggest()).data).toEqual([]);
    expect((await c.suggest('mr')).data).toEqual([{ channel_name: 'A' }]);
  });
});
