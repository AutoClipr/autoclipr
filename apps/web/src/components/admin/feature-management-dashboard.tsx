"use client";

/**
 * Admin → Feature Management. Switches the Create page's video inputs on and
 * off. Stored in platform_feature_settings; the API enforces every switch and
 * records each change in the admin audit log.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Link2, Loader2, Power, RefreshCw, SlidersHorizontal, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ConfirmDialog, adminApi } from "./coupon-ui";
import { KpiCard, Skeleton } from "./ui";

type Provider = "youtube" | "vimeo" | "loom" | "googleDrive" | "directMp4";
type Config = {
  videoSources: {
    urlImport: { enabled: boolean; providers: Record<Provider, boolean> };
    localUpload: { enabled: boolean };
  };
  updatedAt: string | null;
  updatedBy: { id: string | null; email: string | null } | null;
  providerLabels: Record<Provider, string>;
  upload: { maxBytes: number; formats: string };
};
type Patch = { urlImport?: { enabled?: boolean; providers?: Partial<Record<Provider, boolean>> }; localUpload?: { enabled?: boolean } };
type Pending = { title: string; body: string; patch: Patch; key: string };

const PROVIDERS: Provider[] = ["youtube", "vimeo", "loom", "googleDrive", "directMp4"];
const card = "rounded-2xl border border-[#263449] bg-[#111B2A]";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never";
const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

function Toggle({ on, busy, onChange, label, size = "md" }: { on: boolean; busy?: boolean; onChange: (v: boolean) => void; label: string; size?: "md" | "sm" }) {
  const sm = size === "sm";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy}
      onClick={() => onChange(!on)}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#54D045]/60 disabled:opacity-60",
        sm ? "h-5 w-9" : "h-6 w-11",
        on ? "bg-[#54D045]" : "bg-[#334155]",
      )}
    >
      <span
        className={cn(
          "inline-block rounded-full bg-white shadow transition-transform duration-200",
          sm ? "h-4 w-4" : "h-5 w-5",
          on ? (sm ? "translate-x-[18px]" : "translate-x-[22px]") : "translate-x-0.5",
        )}
      />
      {busy && <Loader2 className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 animate-spin text-[#0B1220]" />}
    </button>
  );
}

function StatusPill({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
        on ? "bg-[#54D045]/12 text-[#8fe383]" : "bg-white/[0.06] text-[#94A3B8]",
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", on ? "bg-[#54D045]" : "bg-[#64748B]")} />
      {on ? "Enabled" : "Disabled"}
    </span>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="text-[#64748B]">{label}</span>
      <span className="text-right text-[#CBD5E1]">{children}</span>
    </div>
  );
}

export function FeatureManagementDashboard() {
  const [data, setData] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await adminApi<Config>("/api/v1/admin/feature-management"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load feature settings.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(patch: Patch, key: string, success: string) {
    setBusy(key);
    try {
      const next = await adminApi<Config>("/api/v1/admin/feature-management", { method: "PATCH", body: JSON.stringify(patch) });
      setData(next);
      toast.success(success);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save. Nothing was changed.");
    } finally {
      setBusy(null);
      setPending(null);
    }
  }

  /** Turning something off asks first; turning it on saves straight away. */
  function change(on: boolean, patch: Patch, key: string, name: string, offBody: string) {
    if (!on) return setPending({ title: `Disable ${name}?`, body: offBody, patch, key });
    void save(patch, key, `${name} enabled.`);
  }

  if (error && !data) {
    return (
      <div className={cn(card, "flex flex-col items-center gap-3 px-6 py-14 text-center")}>
        <XCircle className="h-8 w-8 text-[#F87171]" />
        <p className="text-sm text-[#CBD5E1]">{error}</p>
        <button onClick={load} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#263449] px-3 text-sm text-[#CBD5E1] hover:bg-[#172235]">
          <RefreshCw className="h-3.5 w-3.5" /> Try again
        </button>
      </div>
    );
  }

  const vs = data?.videoSources;
  const enabledCount = vs ? Number(vs.urlImport.enabled) + Number(vs.localUpload.enabled) : 0;
  const providersOn = vs ? PROVIDERS.filter((p) => vs.urlImport.providers[p]).length : 0;
  const updatedBy = data?.updatedBy?.email ?? (data?.updatedBy?.id ? "Admin" : "—");

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            <SlidersHorizontal className="h-5 w-5 text-[#54D045]" /> Feature Management
          </h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Control platform features, user access, and availability across AutoClipr.</p>
        </div>
        <p className="inline-flex items-center gap-1.5 rounded-lg border border-[#54D045]/25 bg-[#54D045]/[0.06] px-3 py-1.5 text-xs text-[#8fe383]">
          <Power className="h-3.5 w-3.5" /> Changes are applied immediately to the user-facing application.
        </p>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!data ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px]" />)
        ) : (
          <>
            <KpiCard icon={SlidersHorizontal} label="Total video input methods" value="2" sub="URL import · Local upload" />
            <KpiCard icon={CheckCircle2} label="Enabled methods" value={String(enabledCount)} sub={`${providersOn} of ${PROVIDERS.length} URL providers on`} />
            <KpiCard icon={XCircle} label="Disabled methods" value={String(2 - enabledCount)} accent="#94A3B8" />
            <KpiCard icon={Clock} label="Last configuration update" value={data.updatedAt ? new Date(data.updatedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "Never"} sub={data.updatedAt ? `${when(data.updatedAt)} · ${updatedBy}` : "Using defaults"} accent="#60A5FA" />
          </>
        )}
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-[#F8FAFC]">Video Creation Settings</h2>
          <p className="text-sm text-[#94A3B8]">Manage the video input methods available to users when creating AI clips.</p>
        </div>

        {!data || !vs ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-[420px] rounded-2xl" />
            <Skeleton className="h-[420px] rounded-2xl" />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Card 1: URL import */}
            <article className={cn(card, "flex flex-col p-5 shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)]", vs.urlImport.enabled && "border-[#54D045]/25")}>
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#54D045]/10 text-[#54D045]"><Link2 className="h-5 w-5" /></span>
                  <div>
                    <h3 className="font-semibold text-[#F8FAFC]">Video URL Import</h3>
                    <p className="mt-0.5 text-sm text-[#94A3B8]">Allow users to paste a supported video URL and generate AI-powered clips.</p>
                  </div>
                </div>
                <Toggle
                  label="Video URL Import"
                  on={vs.urlImport.enabled}
                  busy={busy === "url"}
                  onChange={(on) => change(on, { urlImport: { enabled: on } }, "url", "Video URL Import", "Users will no longer see “From URL” on the Create page, and the API will reject new URL imports. Imports already running are not affected.")}
                />
              </div>

              <div className="mt-4 divide-y divide-[#1E2A3B] border-t border-[#1E2A3B]">
                <Meta label="Status"><StatusPill on={vs.urlImport.enabled} /></Meta>
                <Meta label="Feature key"><code className="rounded bg-[#0D1523] px-1.5 py-0.5 text-xs text-[#94A3B8]">video_url_import</code></Meta>
                <Meta label="Supported sources">{PROVIDERS.map((p) => data.providerLabels[p]).join(", ")}</Meta>
                <Meta label="Last updated">{when(data.updatedAt)}</Meta>
                <Meta label="Updated by">{updatedBy}</Meta>
              </div>

              <div className="mt-4 rounded-xl border border-[#1E2A3B] bg-[#0D1523] p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#64748B]">URL providers</p>
                <ul className="space-y-1">
                  {PROVIDERS.map((p) => {
                    const on = vs.urlImport.providers[p];
                    const name = data.providerLabels[p];
                    return (
                      <li key={p} className={cn("flex items-center justify-between rounded-lg px-2 py-1.5", !vs.urlImport.enabled && "opacity-50")}>
                        <span className="flex items-center gap-2 text-sm text-[#CBD5E1]">
                          <span className={cn("h-1.5 w-1.5 rounded-full", on ? "bg-[#54D045]" : "bg-[#64748B]")} /> {name}
                        </span>
                        <Toggle
                          size="sm"
                          label={`${name} links`}
                          on={on}
                          busy={busy === `p:${p}`}
                          onChange={(v) => change(v, { urlImport: { providers: { [p]: v } } }, `p:${p}`, `${name} links`, `Users will not be able to import ${name} links, and the API will reject them. Other providers keep working.`)}
                        />
                      </li>
                    );
                  })}
                </ul>
                {!vs.urlImport.enabled && <p className="mt-2 text-xs text-[#64748B]">URL import is off, so no provider is available to users.</p>}
              </div>
            </article>

            {/* Card 2: Local upload */}
            <article className={cn(card, "flex flex-col p-5 shadow-[0_10px_30px_-12px_rgba(0,0,0,0.6)]", vs.localUpload.enabled && "border-[#54D045]/25")}>
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#60A5FA]/10 text-[#60A5FA]"><Upload className="h-5 w-5" /></span>
                  <div>
                    <h3 className="font-semibold text-[#F8FAFC]">Local Video Upload</h3>
                    <p className="mt-0.5 text-sm text-[#94A3B8]">Allow users to upload videos directly from their local device.</p>
                  </div>
                </div>
                <Toggle
                  label="Local Video Upload"
                  on={vs.localUpload.enabled}
                  busy={busy === "file"}
                  onChange={(on) => change(on, { localUpload: { enabled: on } }, "file", "Local Video Upload", "Users will no longer see “Upload File” on the Create page, and the API will refuse new uploads. Uploads already in progress can finish.")}
                />
              </div>

              <div className="mt-4 divide-y divide-[#1E2A3B] border-t border-[#1E2A3B]">
                <Meta label="Status"><StatusPill on={vs.localUpload.enabled} /></Meta>
                <Meta label="Feature key"><code className="rounded bg-[#0D1523] px-1.5 py-0.5 text-xs text-[#94A3B8]">local_video_upload</code></Meta>
                <Meta label="Upload availability">{vs.localUpload.enabled ? "Available to all users" : "Hidden and blocked"}</Meta>
                <Meta label="Supported formats">{data.upload.formats}</Meta>
                <Meta label="Maximum upload size">{mb(data.upload.maxBytes)}</Meta>
                <Meta label="Last updated">{when(data.updatedAt)}</Meta>
                <Meta label="Updated by">{updatedBy}</Meta>
              </div>
              <p className="mt-4 text-xs text-[#64748B]">
                Size and formats come from the existing storage and upload configuration and are shown for reference.
              </p>
            </article>
          </div>
        )}
      </section>

      {pending && (
        <ConfirmDialog
          title={pending.title}
          body={pending.body}
          confirmLabel="Disable"
          danger
          busy={busy === pending.key}
          onConfirm={() => void save(pending.patch, pending.key, `${pending.title.replace(/^Disable |\?$/g, "")} disabled.`)}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
