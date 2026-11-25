import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '../../common/supabase-client';

@Injectable()
export class StorageService {
  private client: SupabaseClient | null = null;

  constructor(private readonly config: ConfigService) {
    const url = this.config.get<string>('supabaseUrl');
    const key = this.config.get<string>('supabaseServiceKey');
    if (url && key) {
      this.client = createServerSupabaseClient(url, key);
    }
  }

  /**
   * Signed URLs are built on SUPABASE_URL, which is the in-cluster gateway and
   * is not reachable from browsers. Swap the origin for SUPABASE_PUBLIC_URL.
   * The path and token are unchanged. Returns the input when unset or invalid.
   */
  private toPublicUrl(signedUrl: string): string {
    const publicUrl = this.config.get<string>('supabasePublicUrl');
    if (!publicUrl) return signedUrl;
    try {
      const target = new URL(publicUrl);
      const url = new URL(signedUrl);
      url.protocol = target.protocol;
      // Set hostname and port separately: setting `host` to a value without a port keeps the old port.
      url.hostname = target.hostname;
      url.port = target.port;
      return url.toString();
    } catch {
      return signedUrl;
    }
  }

  createUploadPath(userId: string, filename: string): string {
    return `${userId}/${Date.now()}_${filename}`;
  }

  async createSignedUploadUrl(
    objectPath: string,
    bucket: string,
  ): Promise<{ signedUrl: string; path: string }> {
    const url = this.config.get<string>('supabaseUrl');
    if (!this.client || !url) {
      return {
        signedUrl: this.toPublicUrl(`${url}/storage/v1/object/${bucket}/${objectPath}`),
        path: objectPath,
      };
    }

    const { data, error } = await this.client.storage
      .from(bucket)
      .createSignedUploadUrl(objectPath, { upsert: true });

    if (error || !data) {
      throw new Error(error?.message ?? 'Failed to create signed upload URL');
    }

    return { signedUrl: this.toPublicUrl(data.signedUrl), path: objectPath };
  }

  clipsBucket(): string {
    return this.config.get<string>('buckets.clips') ?? 'clips';
  }

  videosBucket(): string {
    return (
      this.config.get<string>('buckets.videos') ??
      process.env.STORAGE_BUCKET_VIDEOS ??
      'videos'
    );
  }

  avatarsBucket(): string {
    return this.config.get<string>('buckets.avatars') ?? 'avatars';
  }

  getPublicObjectUrl(bucket: string, objectPath: string): string {
    const base = (this.config.get<string>('supabaseUrl') ?? '').replace(/\/$/, '');
    return `${base}/storage/v1/object/public/${bucket}/${objectPath}`;
  }

  clipThumbPath(clipStoragePath: string): string {
    if (!clipStoragePath) return '';
    if (/_thumb\.jpe?g$/i.test(clipStoragePath)) return clipStoragePath;
    return clipStoragePath.replace(/\.mp4$/i, '_thumb.jpg');
  }

  parseObjectPathFromUrl(
    url: string | null | undefined,
    bucket: string,
  ): string | null {
    if (!url) return null;

    const marker = `/storage/v1/object/`;
    const idx = url.indexOf(marker);
    if (idx === -1) return null;

    let rest = url.slice(idx + marker.length);
    const query = rest.indexOf('?');
    if (query !== -1) rest = rest.slice(0, query);

    const parts = rest.split('/').filter(Boolean);
    if (parts[0] === 'public' || parts[0] === 'sign' || parts[0] === 'authenticated') {
      parts.shift();
    }
    if (parts[0] !== bucket) return null;
    parts.shift();

    return parts.length ? parts.join('/') : null;
  }

  /**
   * Bucket-relative object path for a stored value. Accepts a plain path (the
   * current format) or a legacy Storage URL. External http(s) links return null.
   */
  objectPathFrom(value: string | null | undefined, bucket: string): string | null {
    if (!value) return null;
    if (value.includes('/storage/v1/object/')) {
      return this.parseObjectPathFromUrl(value, bucket);
    }
    if (/^https?:\/\//i.test(value)) return null;
    return value;
  }

  /**
   * Browser-usable value for a stored object: a short-lived signed URL for a
   * storage object, or the original link when it points outside Supabase.
   */
  async signedUrlFor(value: string | null | undefined, bucket: string): Promise<string | null> {
    if (!value) return null;
    const path = this.objectPathFrom(value, bucket);
    if (path) return this.createSignedDownloadUrl(bucket, path);
    return /^https?:\/\//i.test(value) && !value.includes('/storage/v1/object/') ? value : null;
  }

  async objectExists(bucket: string, objectPath: string): Promise<boolean> {
    if (!this.client || !objectPath) return false;

    const slash = objectPath.lastIndexOf('/');
    const dir = slash >= 0 ? objectPath.slice(0, slash) : '';
    const name = slash >= 0 ? objectPath.slice(slash + 1) : objectPath;

    const { data, error } = await this.client.storage
      .from(bucket)
      .list(dir, { search: name, limit: 1 });

    if (error || !data?.length) return false;
    return data.some((entry) => entry.name === name);
  }

  async createSignedDownloadUrl(
    bucket: string,
    objectPath: string,
    expiresInSeconds = 3600,
  ): Promise<string | null> {
    if (!this.client || !objectPath) return null;

    const { data, error } = await this.client.storage
      .from(bucket)
      .createSignedUrl(objectPath, expiresInSeconds);

    if (error || !data?.signedUrl) return null;
    return this.toPublicUrl(data.signedUrl);
  }

  async removeObjects(bucket: string, objectPaths: string[]): Promise<void> {
    if (!this.client || !objectPaths.length) return;

    const paths = [...new Set(objectPaths.filter(Boolean))];
    const { error } = await this.client.storage.from(bucket).remove(paths);
    if (error) {
      throw new Error(error.message);
    }
  }
}
