import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmProvider } from '../assistant/llm-provider';
import { StorageService } from '../storage/storage.service';
import { VideosRepository } from '../videos/videos.repository';
import type { CopyAction, SuggestCopyDto } from '../platforms/dto/platform.dto';
import { ClipsRepository } from './clips.repository';

export type CopySuggestion = { text?: string; hashtags?: string[] };

/** Longest transcript excerpt sent to the model. */
const MAX_TRANSCRIPT_CHARS = 3000;

const PLATFORM_RULES = {
  youtube: 'YouTube Shorts. Titles: at most 100 characters, curiosity-driven, no clickbait lies, no hashtags in the title. Descriptions: 1-3 short lines.',
  instagram: 'Instagram Reels. Captions: a strong first line (it is cut off after ~125 characters), short lines, at most 2 emojis, a light call to action. No hashtags inside the caption text.',
  facebook: 'Facebook Reels. Descriptions: a clear first line that works without context (cut off after ~125 characters), short and conversational, at most 2 emojis, a light call to action. No hashtags inside the text.',
} as const;

const ACTION_TASK: Record<CopyAction, string> = {
  title: 'Write one title for this clip.',
  caption: 'Write one caption/description for this clip.',
  hashtags: 'Suggest 8 relevant hashtags. Only tags that describe what the clip is actually about; no generic viral tags like fyp or viral.',
  engaging: 'Rewrite the CURRENT text to be more engaging and hook-driven. Keep its meaning and facts.',
  professional: 'Rewrite the CURRENT text in a professional, credible tone. Keep its meaning and facts.',
  casual: 'Rewrite the CURRENT text in a casual, friendly tone. Keep its meaning and facts.',
  rewrite: 'Write a fresh alternative version of the CURRENT text. Keep its meaning and facts.',
};

/** Converts SRT/VTT subtitles to plain text. */
export function subtitlesToText(srt: string): string {
  return srt
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes('-->') && !/^WEBVTT/.test(l))
    .map((l) => l.replace(/<[^>]+>/g, '').trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parses the model's JSON reply; tolerant of code fences and stray text. */
export function parseSuggestion(raw: string, action: CopyAction): CopySuggestion {
  const match = raw.match(/\{[\s\S]*\}/);
  let obj: { text?: unknown; hashtags?: unknown } = {};
  try {
    obj = match ? JSON.parse(match[0]) : {};
  } catch {
    obj = {};
  }
  const tags = Array.isArray(obj.hashtags)
    ? [...new Set(obj.hashtags.map((t) => String(t).replace(/^#+/, '').replace(/[^\p{L}\p{M}\p{N}_]/gu, '')).filter((t) => t && t.length <= 60))].slice(0, 15)
    : [];
  if (action === 'hashtags') return { hashtags: tags };
  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  return { text, ...(tags.length ? { hashtags: tags } : {}) };
}

/**
 * Writing help for the publish composer, grounded in what the clip says
 * (its subtitles) rather than the title alone.
 */
@Injectable()
export class ClipCopyService {
  private readonly logger = new Logger(ClipCopyService.name);

  constructor(
    private readonly llm: LlmProvider,
    private readonly clipsRepo: ClipsRepository,
    private readonly videosRepo: VideosRepository,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  async suggest(userId: string, clipId: string, dto: SuggestCopyDto): Promise<CopySuggestion> {
    if (!this.llm.isConfigured) throw new ServiceUnavailableException('AI writing is unavailable right now.');
    const rewriting = dto.action === 'engaging' || dto.action === 'professional' || dto.action === 'casual' || dto.action === 'rewrite';
    if (rewriting && !dto.current?.trim()) throw new BadRequestException('Write something first, then change its tone.');

    const clip = await this.clipsRepo.getById(clipId, userId);
    if (!clip) throw new NotFoundException('Clip not found');
    const video = clip.video_id ? await this.videosRepo.getById(clip.video_id, userId).catch(() => null) : null;
    const transcript = (await this.clipTranscript(clip.subtitle_url)) || String(video?.analysis?.transcript_preview ?? '');

    const limit = dto.platform === 'youtube' && dto.action === 'title' ? 100 : dto.platform === 'youtube' ? 4500 : 2200;
    const system = [
      'You write social media copy for short vertical video clips.',
      `Platform: ${PLATFORM_RULES[dto.platform]}`,
      'Use only facts present in the clip context. Never invent numbers, names or claims.',
      'Write in the same language as the transcript.',
      'Reply with JSON only: {"text": string, "hashtags": string[]} — hashtags without the # sign.',
    ].join('\n');
    const user = [
      `Task: ${ACTION_TASK[dto.action]} Keep "text" under ${limit} characters.`,
      `Clip title: ${clip.title ?? ''}`,
      video?.title ? `Source video: ${video.title}` : '',
      transcript ? `What is said in the clip: ${transcript.slice(0, MAX_TRANSCRIPT_CHARS)}` : 'No transcript is available; rely on the titles.',
      dto.current?.trim() ? `CURRENT text: ${dto.current.trim().slice(0, 5000)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    let raw = '';
    try {
      raw = await this.llm.chat(
        [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        { maxTokens: 2000, feature: 'copy_suggestions', userId },
      );
    } catch (err) {
      this.logger.warn(`Copy suggestion failed for clip ${clipId}: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException('AI writing failed. Try again in a moment.');
    }
    const out = parseSuggestion(raw, dto.action);
    if (out.text) out.text = out.text.slice(0, limit);
    if (!out.text && !out.hashtags?.length) {
      this.logger.warn(`Unusable copy suggestion for clip ${clipId} (${raw.length} chars): ${raw.slice(0, 200)}`);
      throw new ServiceUnavailableException('AI returned nothing usable. Try again.');
    }
    return out;
  }

  private async clipTranscript(subtitleUrl: string | null | undefined): Promise<string> {
    try {
      const url = await this.storage.signedUrlFor(subtitleUrl, this.config.get<string>('buckets.clips') ?? 'clips');
      if (!url) return '';
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return res.ok ? subtitlesToText(await res.text()) : '';
    } catch {
      return '';
    }
  }
}
