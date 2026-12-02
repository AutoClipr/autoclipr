import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';

const GRAPH = 'https://graph.facebook.com/v21.0';
const RUPLOAD = 'https://rupload.facebook.com/video-upload/v21.0';

type UploadReelOptions = {
  /** Page access token (from Facebook Login; does not expire). */
  pageToken: string;
  pageId: string;
  description: string;
  localClipPath: string;
};

type ReelStatus = {
  status?: {
    video_status?: string;
    uploading_phase?: { status?: string };
    processing_phase?: { status?: string; error?: { message?: string } };
    publishing_phase?: { status?: string; error?: { message?: string } };
  };
};

/**
 * Publishes a clip as a Facebook Reel on a Page, using the Reels Publishing API:
 * start an upload session → send the file bytes → finish with PUBLISHED → wait.
 */
@Injectable()
export class FacebookPublisherService {
  private readonly logger = new Logger(FacebookPublisherService.name);

  async uploadReel(opts: UploadReelOptions): Promise<{ postId: string | null; postUrl: string | null }> {
    const file = await fs.readFile(opts.localClipPath);

    // 1. Start an upload session.
    const start = await this.graph<{ video_id?: string }>(`${GRAPH}/${opts.pageId}/video_reels`, {
      upload_phase: 'start',
      access_token: opts.pageToken,
    });
    const videoId = start.video_id;
    if (!videoId) throw new Error('Facebook did not start an upload session.');

    // 2. Upload the bytes.
    const up = await fetch(`${RUPLOAD}/${videoId}`, {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${opts.pageToken}`,
        offset: '0',
        file_size: String(file.length),
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    });
    const upBody = (await up.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } };
    if (!up.ok || upBody.success === false) {
      throw new Error(`Facebook upload failed: ${upBody.error?.message ?? up.statusText}`);
    }

    // 3. Finish and publish.
    const done = await this.graph<{ success?: boolean }>(`${GRAPH}/${opts.pageId}/video_reels`, {
      upload_phase: 'finish',
      video_id: videoId,
      video_state: 'PUBLISHED',
      description: opts.description.slice(0, 2200),
      access_token: opts.pageToken,
    });
    if (done.success === false) throw new Error('Facebook refused to publish the Reel.');

    // 4. Wait for processing so a failure surfaces here, not silently on Facebook.
    await this.waitForPublished(videoId, opts.pageToken);

    this.logger.log(`Facebook Reel published: ${videoId}`);
    return { postId: videoId, postUrl: `https://www.facebook.com/reel/${videoId}` };
  }

  private async graph<T>(url: string, params: Record<string, string>): Promise<T> {
    const res = await fetch(url, { method: 'POST', body: new URLSearchParams(params) });
    const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok || body.error) throw new Error(`Facebook API error: ${body.error?.message ?? res.statusText}`);
    return body;
  }

  /** Poll for up to ~5 minutes. */
  private async waitForPublished(videoId: string, token: string): Promise<void> {
    for (let i = 0; i < 60; i++) {
      const res = await fetch(`${GRAPH}/${videoId}?fields=status&access_token=${encodeURIComponent(token)}`);
      const body = (await res.json().catch(() => ({}))) as ReelStatus;
      const s = body.status;
      const err = s?.processing_phase?.error?.message ?? s?.publishing_phase?.error?.message;
      if (s?.video_status === 'error' || s?.processing_phase?.status === 'error' || s?.publishing_phase?.status === 'error') {
        throw new Error(`Facebook could not process the Reel${err ? `: ${err}` : '.'}`);
      }
      if (s?.publishing_phase?.status === 'complete' || s?.video_status === 'ready') return;
      await new Promise((r) => setTimeout(r, 5000));
    }
    // Still processing: Facebook will finish it; don't fail a post that went through.
    this.logger.warn(`Facebook Reel ${videoId} still processing after 5 minutes`);
  }
}
