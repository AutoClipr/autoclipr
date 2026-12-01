import Link from "next/link";
import { Clapperboard, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { apiFetch, type Clip, type Profile, type Video } from "@/lib/api";
import { planLabel } from "@/lib/plans";
import { ClipsList, type ClipStats } from "@/components/dashboard/clips-list";
import { ProcessingVideosPanel } from "@/components/dashboard/processing-videos-panel";
import { AlbumsGrid } from "@/components/dashboard/albums-grid";
import { ReloadButton } from "@/components/dashboard/reload-button";

export const metadata = { title: "Clips" };

const IN_PROGRESS_STATUSES = new Set(["importing", "uploading", "processing", "analyzing", "failed"]);

export default async function ClipsPage() {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session!.access_token;

  const [clipsRes, videosRes, me, statsRes] = await Promise.all([
    apiFetch<Clip[]>("/api/v1/clips?limit=24&sort=score_desc", { token }),
    apiFetch<Video[]>("/api/v1/videos?limit=24", { token }),
    apiFetch<Profile>("/api/v1/users/me", { token }),
    apiFetch<ClipStats>("/api/v1/clips/stats", { token }),
  ]);

  const loadFailed = !clipsRes.success;
  const clips = clipsRes.data ?? [];
  const totalClips = clipsRes.meta?.total ?? clips.length;
  const allVideos = videosRes.data ?? [];
  const processingVideos = allVideos.filter((v) => IN_PROGRESS_STATUSES.has(v.status));

  // Real totals from the API (not just the clips this page happened to load).
  const stats = statsRes.data ?? null;

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F4F7FB] sm:text-3xl">My Clips</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Explore, edit, and publish your AI-generated shorts.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-9 items-center rounded-lg border border-[#54D045]/30 bg-[#54D045]/10 px-3 text-xs font-semibold tabular-nums text-[#a6ec9c]">
            {stats?.total ?? totalClips} clip{(stats?.total ?? totalClips) === 1 ? "" : "s"}
          </span>
          <ReloadButton hasProcessing={processingVideos.length > 0} />
          <Link href="/create" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#050914] hover:bg-[#62dc53]">
            <Sparkles className="h-4 w-4" /> Create new clips
          </Link>
        </div>
      </header>

      {processingVideos.length > 0 && <ProcessingVideosPanel videos={processingVideos} />}

      <AlbumsGrid
        videos={allVideos}
        hasMore={!!videosRes.meta?.has_more}
        planLabel={planLabel(me.data?.subscription_tier)}
      />

      <section>
        <h2 className="sr-only">All clips</h2>
        {loadFailed ? (
          <div className="flex flex-col items-center rounded-xl border border-[#F87171]/25 bg-[#F87171]/[0.05] px-6 py-12 text-center">
            <p className="font-medium text-[#F4F7FB]">We couldn&apos;t load your clips</p>
            <p className="mt-1 text-sm text-[#94A3B8]">Please try again in a moment.</p>
            <div className="mt-5">
              <ReloadButton />
            </div>
          </div>
        ) : clips.length === 0 && processingVideos.length > 0 ? (
          <div className="flex flex-col items-center rounded-xl border border-dashed border-[#253247] px-6 py-16 text-center">
            <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl border border-[#54D045]/30 bg-[#54D045]/10">
              <Clapperboard className="h-6 w-6 text-[#a6ec9c]" />
            </span>
            <p className="text-lg font-semibold text-[#F4F7FB]">Your clips are on the way</p>
            <p className="mt-2 max-w-sm text-sm text-[#94A3B8]">Your videos are still processing. Finished clips will show up here automatically.</p>
          </div>
        ) : (
          <ClipsList clips={clips} total={totalClips} initialSort="score_desc" stats={stats} />
        )}
      </section>
    </div>
  );
}

