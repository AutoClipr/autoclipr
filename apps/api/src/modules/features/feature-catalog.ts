/**
 * The feature catalog: every flag AutoClipr knows about. This file defines
 * which keys exist, their defaults and rules; the platform_feature_flags table
 * holds the live state (enabled, status, credits, config) that admins change.
 *
 * Adding a feature = one entry here (seeded into the table on API start) plus
 * an enforcement call (FeatureManagementService.assertEnabled) where it runs.
 */
import { TRANSLATE_LANGUAGES, type EnhancementId } from '../../common/enhancements';

export const FEATURE_CATEGORIES = [
  'video_creation',
  'ai_enhancements',
  'audio_processing',
  'video_editing',
  'translation_localization',
  'social_publishing',
  'platform_integrations',
  'account_subscription',
] as const;
export type FeatureCategory = (typeof FEATURE_CATEGORIES)[number];

/** coming_soon is fixed for features whose implementation doesn't exist. */
export const FEATURE_STATUSES = ['standard', 'beta', 'premium', 'coming_soon'] as const;
export type FeatureStatus = (typeof FEATURE_STATUSES)[number];

export const URL_PROVIDERS = ['youtube', 'vimeo', 'loom', 'googleDrive', 'directMp4'] as const;
export type UrlProvider = (typeof URL_PROVIDERS)[number];

export const PROVIDER_LABELS: Record<UrlProvider, string> = {
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  loom: 'Loom',
  googleDrive: 'Google Drive',
  directMp4: 'Direct MP4',
};

/** Config parameters a feature accepts. Anything else is rejected. */
export type ConfigSchema =
  | { kind: 'providers' }
  | { kind: 'languages'; options: readonly string[] };

export interface FeatureDefinition {
  key: string;
  name: string;
  description: string;
  category: FeatureCategory;
  /** Default classification for a new row. Ignored (coming_soon) when not implemented. */
  status: Exclude<FeatureStatus, 'coming_soon'>;
  /** False when the capability isn't built: shown as Coming Soon and can't be enabled. */
  implemented: boolean;
  /** Keys that must be enabled for this one to be enabled. */
  dependsOn?: string[];
  /** Credits charged per unit; `default` seeds the table, admins can change it. */
  credit?: { unit: 'minute' | 'clip'; default: number };
  config?: ConfigSchema;
  /**
   * Costs us money (AI providers, rendering). If the flag store can't be read
   * and nothing is cached, these fail closed (treated as off).
   */
  costGenerating: boolean;
  /** Where the flag applies: the enhancement or hook kind it gates. */
  enhancement?: EnhancementId;
  hookKind?: 'viral' | 'headline';
  /** Publishing platform id used by clip_publications / platform_connections. */
  platform?: string;
}

const lang = { kind: 'languages', options: TRANSLATE_LANGUAGES } as const;

export const FEATURE_CATALOG: FeatureDefinition[] = [
  // A. Video creation
  { key: 'video_url_import', name: 'Video URL Import', description: 'Allow users to import videos using supported public video URLs.', category: 'video_creation', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], config: { kind: 'providers' }, costGenerating: true },
  { key: 'local_video_upload', name: 'Local Video Upload', description: 'Allow users to upload videos from their local devices.', category: 'video_creation', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], costGenerating: true },
  { key: 'ai_clip_generation', name: 'AI Clip Generation', description: 'Enable AI-powered video analysis and automatic clip generation.', category: 'video_creation', status: 'standard', implemented: true, costGenerating: true },
  { key: 'custom_clip_length', name: 'Custom Clip Length', description: 'Allow users to select their preferred clip durations.', category: 'video_creation', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], costGenerating: false },
  { key: 'subtitle_upload', name: 'Subtitle Upload', description: 'Allow users to upload external SRT subtitle files.', category: 'video_creation', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], costGenerating: false },

  // B. AI enhancements
  { key: 'ai_captions', name: 'Caption Styles', description: 'Animated caption styles burned into clips. Charged per clip while captions are on; users can turn captions off.', category: 'ai_enhancements', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'clip', default: 1 }, costGenerating: true },
  { key: 'ai_motion_graphics', name: 'AI Motion Graphics', description: 'Generate animated motion graphics for video clips.', category: 'ai_enhancements', status: 'beta', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 6 }, costGenerating: true, enhancement: 'motion_graphics' },
  { key: 'ai_emojis', name: 'AI Emojis', description: 'Generate and add AI-powered emojis to video clips.', category: 'ai_enhancements', status: 'beta', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, costGenerating: true, enhancement: 'ai_emojis' },
  { key: 'auto_b_roll', name: 'Auto B-roll', description: 'Generate or insert relevant supporting visuals into clips.', category: 'ai_enhancements', status: 'premium', implemented: false, dependsOn: ['ai_clip_generation'], costGenerating: true },
  { key: 'ai_hooks', name: 'AI Hooks', description: 'Generate engaging animated opening hooks.', category: 'ai_enhancements', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'clip', default: 2 }, costGenerating: true, hookKind: 'viral' },
  { key: 'ai_headlines', name: 'AI Headlines', description: 'Generate headline styles for video content.', category: 'ai_enhancements', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'clip', default: 1 }, costGenerating: true, hookKind: 'headline' },

  // C. Audio processing
  { key: 'speech_cleanup', name: 'Speech Cleanup', description: 'Remove unnecessary pauses and filler words from speech.', category: 'audio_processing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, costGenerating: true, enhancement: 'speech_cleanup' },
  { key: 'enhance_audio', name: 'Enhance Audio', description: 'Less background noise, clearer speech and even volume.', category: 'audio_processing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 6 }, costGenerating: true, enhancement: 'enhance_audio' },
  { key: 'auto_sfx', name: 'Auto SFX', description: 'Sound effects on cuts, zooms and punchlines.', category: 'audio_processing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 7 }, costGenerating: true, enhancement: 'auto_sfx' },
  { key: 'audio_enhancement', name: 'Audio Enhancement', description: 'Advanced audio processing capabilities where supported.', category: 'audio_processing', status: 'premium', implemented: false, dependsOn: ['ai_clip_generation'], costGenerating: true },

  // D. Video editing
  { key: 'auto_zoom', name: 'Auto Zoom', description: 'Smooth punch-in zooms on emphasised moments.', category: 'video_editing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, costGenerating: true, enhancement: 'auto_zoom' },
  { key: 'auto_transitions', name: 'Auto Transitions', description: 'Transitions where clip parts join (hook, intro, outro).', category: 'video_editing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, costGenerating: true, enhancement: 'transitions' },
  { key: 'auto_color_correction', name: 'Auto Color Correction', description: 'Balanced exposure, contrast, saturation and white balance.', category: 'video_editing', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, costGenerating: true, enhancement: 'color_correction' },
  { key: 'eye_contact_correction', name: 'Eye Contact Correction', description: 'Redirects the speaker’s gaze to the camera.', category: 'video_editing', status: 'premium', implemented: false, dependsOn: ['ai_clip_generation'], costGenerating: true, enhancement: 'eye_contact' },

  // E. Translation & localization
  { key: 'voice_dubbing', name: 'Voice Dubbing', description: 'Translated AI voice over the original background audio.', category: 'translation_localization', status: 'premium', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 10 }, config: lang, costGenerating: true, enhancement: 'voice_dubbing' },
  { key: 'caption_translation', name: 'Caption Translation', description: 'Allow users to translate generated captions into supported languages.', category: 'translation_localization', status: 'standard', implemented: true, dependsOn: ['ai_clip_generation'], credit: { unit: 'minute', default: 0 }, config: lang, costGenerating: true, enhancement: 'caption_translation' },

  // F. Social publishing
  { key: 'social_media_publishing', name: 'Social Media Publishing', description: 'Publish finished clips to connected social accounts.', category: 'social_publishing', status: 'standard', implemented: true, costGenerating: false },
  { key: 'post_scheduling', name: 'Post Scheduling', description: 'Schedule posts for a later date and time.', category: 'social_publishing', status: 'standard', implemented: true, dependsOn: ['social_media_publishing'], costGenerating: false },
  { key: 'youtube_publishing', name: 'YouTube Publishing', description: 'Publish clips to YouTube Shorts.', category: 'social_publishing', status: 'standard', implemented: true, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'youtube' },
  { key: 'instagram_publishing', name: 'Instagram Publishing', description: 'Publish clips as Instagram Reels.', category: 'social_publishing', status: 'standard', implemented: true, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'instagram' },
  { key: 'facebook_publishing', name: 'Facebook Publishing', description: 'Publish clips as Facebook Page Reels.', category: 'social_publishing', status: 'standard', implemented: true, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'facebook' },
  { key: 'tiktok_publishing', name: 'TikTok Publishing', description: 'Publish clips to TikTok.', category: 'social_publishing', status: 'standard', implemented: false, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'tiktok' },
  { key: 'linkedin_publishing', name: 'LinkedIn Publishing', description: 'Publish clips to LinkedIn.', category: 'social_publishing', status: 'standard', implemented: false, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'linkedin' },
  { key: 'x_publishing', name: 'X Publishing', description: 'Publish clips to X.', category: 'social_publishing', status: 'standard', implemented: false, dependsOn: ['social_media_publishing'], costGenerating: false, platform: 'x' },
];

export const definitionFor = (key: string) => FEATURE_CATALOG.find((d) => d.key === key);
export const featureForEnhancement = (id: string) => FEATURE_CATALOG.find((d) => d.enhancement === id);
export const featureForHookKind = (kind: string) => FEATURE_CATALOG.find((d) => d.hookKind === kind);
export const featureForPlatform = (platform: string) => FEATURE_CATALOG.find((d) => d.platform === platform);

/** Keys of features that list `key` as a dependency. */
export const dependentsOf = (key: string) => FEATURE_CATALOG.filter((d) => d.dependsOn?.includes(key)).map((d) => d.key);

/** Default config for a new row. */
export function defaultConfig(def: FeatureDefinition): Record<string, unknown> {
  if (def.config?.kind === 'providers') return { providers: Object.fromEntries(URL_PROVIDERS.map((p) => [p, true])) };
  if (def.config?.kind === 'languages') return { languages: [...def.config.options] };
  return {};
}
