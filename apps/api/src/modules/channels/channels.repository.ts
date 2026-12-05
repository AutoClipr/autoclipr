import { Injectable } from '@nestjs/common';
import { SupabaseAdminService } from '../../database/supabase-admin.service';

export interface YoutubeChannel {
  id: string;
  user_id: string;
  channel_url: string;
  channel_name: string;
  thumbnail_url: string | null;
  is_trial_channel: boolean;
  created_at: string;
  youtube_channel_id?: string | null;
  channel_handle?: string | null;
  subscriber_count?: number | null;
  video_count?: number | null;
  monitoring_enabled?: boolean;
  last_synced_at?: string | null;
  sync_error?: string | null;
  websub_expires_at?: string | null;
}

export type ChannelMetaUpdate = Partial<
  Pick<
    YoutubeChannel,
    | 'youtube_channel_id'
    | 'channel_handle'
    | 'subscriber_count'
    | 'video_count'
    | 'thumbnail_url'
    | 'channel_name'
    | 'monitoring_enabled'
    | 'last_synced_at'
    | 'sync_error'
    | 'websub_expires_at'
  >
>;

const CHANNEL_COLUMNS =
  'id, user_id, channel_url, channel_name, thumbnail_url, is_trial_channel, created_at, youtube_channel_id, channel_handle, subscriber_count, video_count, monitoring_enabled, last_synced_at, sync_error, websub_expires_at';

@Injectable()
export class ChannelsRepository {
  constructor(private readonly supabase: SupabaseAdminService) {}

  async listByUser(userId: string): Promise<YoutubeChannel[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .select(CHANNEL_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data ?? []) as YoutubeChannel[];
  }

  async create(data: {
    user_id: string;
    channel_url: string;
    channel_name: string;
    thumbnail_url?: string;
    is_trial_channel?: boolean;
  }): Promise<YoutubeChannel> {
    const { data: row, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .insert({
        user_id: data.user_id,
        channel_url: data.channel_url,
        channel_name: data.channel_name,
        thumbnail_url: data.thumbnail_url ?? null,
        is_trial_channel: data.is_trial_channel ?? true,
      })
      .select(CHANNEL_COLUMNS)
      .single();

    if (error) throw new Error(error.message);
    if (!row) throw new Error('Failed to connect channel');
    return row as YoutubeChannel;
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');

    if (error) throw new Error(error.message);
    return (data?.length ?? 0) > 0;
  }

  async findOwned(id: string, userId: string): Promise<YoutubeChannel | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .select(CHANNEL_COLUMNS)
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as YoutubeChannel | null) ?? null;
  }

  async findById(id: string): Promise<YoutubeChannel | null> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .select(CHANNEL_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as YoutubeChannel | null) ?? null;
  }

  async update(id: string, patch: ChannelMetaUpdate): Promise<void> {
    const { error } = await this.supabase.getClient().from('youtube_channels').update(patch).eq('id', id);
    if (error) throw new Error(error.message);
  }

  /** Monitored channels not synced since `before` (never-synced first). */
  async listDueForSync(before: string, limit: number): Promise<YoutubeChannel[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .select(CHANNEL_COLUMNS)
      .eq('monitoring_enabled', true)
      .or(`last_synced_at.is.null,last_synced_at.lt.${before}`)
      .order('last_synced_at', { ascending: true, nullsFirst: true })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as YoutubeChannel[];
  }

  /** Monitored channels whose WebSub lease ends before `before`. */
  async listWebsubDue(before: string, limit: number): Promise<YoutubeChannel[]> {
    const { data, error } = await this.supabase
      .getClient()
      .from('youtube_channels')
      .select(CHANNEL_COLUMNS)
      .eq('monitoring_enabled', true)
      .not('youtube_channel_id', 'is', null)
      .or(`websub_expires_at.is.null,websub_expires_at.lt.${before}`)
      .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as YoutubeChannel[];
  }

  /** Typeahead over tracked creator channels (name or handle), most subscribed first. */
  async suggest(q: string, limit = 6): Promise<ChannelSuggestion[]> {
    const term = q.replace(/[^\p{L}\p{N}@._\- ]/gu, '').trim().replace(/^@/, '');
    if (!term) return [];
    const { data, error } = await this.supabase
      .getClient()
      .from('creator_channels')
      .select('channel_id, channel_handle, channel_name, avatar_url, subscriber_count')
      .eq('is_active', true)
      .or(`channel_name.ilike.%${term}%,channel_handle.ilike.%${term}%`)
      .order('subscriber_count', { ascending: false, nullsFirst: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return ((data ?? []) as Array<{
      channel_id: string;
      channel_handle: string | null;
      channel_name: string;
      avatar_url: string | null;
      subscriber_count: number | null;
    }>).map((r) => {
      const handle = r.channel_handle ? (r.channel_handle.startsWith('@') ? r.channel_handle : `@${r.channel_handle}`) : null;
      return {
        channel_url: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${r.channel_id}`,
        channel_name: r.channel_name,
        channel_handle: handle,
        thumbnail_url: r.avatar_url,
        subscriber_count: r.subscriber_count,
      };
    });
  }
}

export interface ChannelSuggestion {
  channel_url: string;
  channel_name: string;
  channel_handle: string | null;
  thumbnail_url: string | null;
  subscriber_count: number | null;
}
