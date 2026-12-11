"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle, Archive, ArrowDown, ArrowUp, Copy, Eye, GripVertical, Instagram, Link2, Loader2, MessageCircle, MoreHorizontal,
  MousePointerClick, Pause, Pencil, Play, Plus, RefreshCw, Send, Trash2, Unplug, UserRound, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  autoReplyApi, draftFrom, emptyDraft, formatCount, previewDm, timeAgo,
  type Automation, type AutomationStatus, type Overview,
} from "@/lib/auto-reply";
import { AutoReplyWizard } from "./auto-reply-wizard";

function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

type Tab = "active" | "paused" | "archived";
const TABS: { id: Tab; label: string; statuses: AutomationStatus[] }[] = [
  { id: "active", label: "Active", statuses: ["active", "draft"] },
  { id: "paused", label: "Paused", statuses: ["paused"] },
  { id: "archived", label: "Archived", statuses: ["archived"] },
];

const CONNECT_ERRORS: Record<string, string> = {
  permissions: "Instagram didn't grant every permission. Connect again and allow comments and messages.",
  in_use: "That Instagram account is already connected to another AutoClipr user.",
  denied: "Instagram connection was cancelled.",
  state: "The Instagram login expired. Please try again.",
  step_exchange: "Instagram refused the sign-in code (step: exchange). Check the app secret and redirect URL, then try again.",
  step_token: "Couldn't get a long-lived Instagram token (step: token). Please try again.",
  step_profile: "Couldn't read your Instagram account (step: profile). Please try again.",
  step_save: "Couldn't save the Instagram connection (step: save). Please try again.",
  no_page:
    "No Instagram professional account was found on your Facebook Pages. Link your Instagram account to a Facebook Page, then connect again.",
};

export function AutoReplyView() {
  const router = useRouter();
  const params = useSearchParams();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("active");
  const [wizard, setWizard] = useState<{ editing: Automation | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "delete"; automation: Automation } | { kind: "disconnect" } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await autoReplyApi<Overview>("");
    if (res.success && res.data) {
      setData(res.data);
      setError(null);
    } else {
      setError(res.error?.message ?? "Couldn't load auto-replies.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Result of the Instagram login redirect.
  useEffect(() => {
    const connected = params.get("connected");
    if (!connected) return;
    if (connected === "success") toast.success("Instagram connected");
    else {
      const message = CONNECT_ERRORS[params.get("reason") ?? ""] ?? "Couldn't connect Instagram. Please try again.";
      const detail = params.get("detail");
      toast.error(message, detail ? { description: detail } : undefined);
    }
    router.replace("/instagram-auto-reply", { scroll: false });
  }, [params, router]);

  const connect = async () => {
    setBusy("connect");
    // Phones sign in through Facebook Login: iOS hands instagram.com links to the Instagram app,
    // which breaks the Instagram Login page. Desktop keeps Instagram Login.
    const path = isMobileDevice() ? "/fb-oauth-url" : "/oauth-url";
    const res = await autoReplyApi<{ url: string }>(path);
    if (res.success && res.data?.url) {
      window.location.href = res.data.url;
      return;
    }
    setBusy(null);
    toast.error(res.error?.message ?? "Couldn't start the Instagram login.");
  };

  const sync = async () => {
    setBusy("sync");
    const res = await autoReplyApi("/account/sync", { method: "POST" });
    setBusy(null);
    if (res.success) toast.success("Account synced");
    else toast.error(res.error?.message ?? "Sync failed.");
    void load();
  };

  const disconnect = async () => {
    setBusy("disconnect");
    const res = await autoReplyApi("/account", { method: "DELETE" });
    setBusy(null);
    setConfirm(null);
    if (res.success) toast.success("Instagram disconnected. Active automations were paused.");
    else toast.error(res.error?.message ?? "Couldn't disconnect.");
    void load();
  };

  const act = async (a: Automation, action: "pause" | "resume" | "archive" | "duplicate" | "delete") => {
    setBusy(a.id);
    const res =
      action === "duplicate"
        ? await autoReplyApi(`/automations/${a.id}/duplicate`, { method: "POST" })
        : action === "delete"
          ? await autoReplyApi(`/automations/${a.id}`, { method: "DELETE" })
          : await autoReplyApi(`/automations/${a.id}/status`, {
              method: "PATCH",
              body: JSON.stringify({ status: action === "pause" ? "paused" : action === "archive" ? "archived" : "active" }),
            });
    setBusy(null);
    setConfirm(null);
    if (!res.success) {
      toast.error(res.error?.message ?? "Something went wrong.");
      return;
    }
    const done = { pause: "Paused", resume: "Activated", archive: "Archived", duplicate: "Duplicated as a draft", delete: "Deleted" }[action];
    toast.success(done);
    void load();
  };

  const all = useMemo(() => data?.automations ?? [], [data]);
  const visible = useMemo(() => all.filter((a) => TABS.find((t) => t.id === tab)!.statuses.includes(a.status)), [all, tab]);
  const counts = useMemo(
    () => Object.fromEntries(TABS.map((t) => [t.id, all.filter((a) => t.statuses.includes(a.status)).length])) as Record<Tab, number>,
    [all],
  );

  /** Moves `id` to `targetIndex` within the visible list, keeping everything else in place. */
  const move = async (id: string, targetIndex: number) => {
    const list = visible.map((a) => a.id);
    const from = list.indexOf(id);
    if (from < 0 || targetIndex < 0 || targetIndex >= list.length || from === targetIndex) return;
    list.splice(targetIndex, 0, list.splice(from, 1)[0]);
    const visibleSet = new Set(list);
    let k = 0;
    const order = all.map((a) => (visibleSet.has(a.id) ? list[k++] : a.id));
    setData((d) => (d ? { ...d, automations: order.map((oid) => d.automations.find((a) => a.id === oid)!) } : d));
    const res = await autoReplyApi("/automations/reorder", { method: "POST", body: JSON.stringify({ ids: order }) });
    if (!res.success) {
      toast.error(res.error?.message ?? "Couldn't save the new order.");
      void load();
    }
  };

  const savedDestinations = useMemo(() => {
    const seen = new Map<string, string | null>();
    for (const a of all) if (!seen.has(a.destination_url)) seen.set(a.destination_url, a.destination_label);
    return Array.from(seen, ([url, label]) => ({ url, label }));
  }, [all]);

  const account = data?.account ?? null;
  const connected = account?.status === "connected";

  return (
    <div className="relative mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.16em] text-[#54D045]">PUBLISH &amp; GROW</p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-[#F8FAFC] sm:text-3xl">Instagram Auto-Reply</h1>
          <p className="mt-1 text-sm text-[#94A3B8]">Turn comments into conversations: DM a link to everyone who comments on your posts.</p>
        </div>
        <button
          type="button"
          disabled={!connected}
          onClick={() => setWizard({ editing: null })}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070B12] shadow-[0_10px_30px_-12px_rgba(84,208,69,0.7)] hover:bg-[#62dc53] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-4 w-4" /> New auto-reply
        </button>
      </div>

      {error && !data ? (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-5 text-sm text-red-200">
          {error}{" "}
          <button type="button" onClick={() => void load()} className="font-medium underline">Retry</button>
        </div>
      ) : !data ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <div className="h-28 animate-pulse rounded-2xl bg-[#0B1220]" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-20 animate-pulse rounded-xl bg-[#0B1220]" />)}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
            {account ? (
              <AccountCard
                account={account}
                busy={busy}
                onSync={sync}
                onReconnect={connect}
                onDisconnect={() => setConfirm({ kind: "disconnect" })}
              />
            ) : (
              <ConnectCard busy={busy === "connect"} onConnect={connect} />
            )}
            <UsageCard used={data.usage.used} limit={data.usage.limit} resetsAt={data.usage.resets_at} plan={data.plan.name} />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat icon={Zap} label="Automations" value={data.stats.automations} />
            <Stat icon={Play} label="Active" value={data.stats.active} />
            <Stat icon={MessageCircle} label="Comments matched" value={data.stats.comments_matched} />
            <Stat icon={Send} label="DMs sent" value={data.stats.dms_sent} />
            <Stat icon={MousePointerClick} label="Link clicks" value={data.stats.link_clicks} />
            <Stat icon={Eye} label="Click rate" value={`${data.stats.ctr}%`} />
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            <div className="flex min-w-0 gap-1 overflow-x-auto rounded-xl border border-[#253244] bg-[#0B1220] p-1 sm:w-fit" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-3.5 text-sm font-medium transition",
                    tab === t.id ? "bg-[#1A2739] text-[#F8FAFC]" : "text-[#94A3B8] hover:text-[#F8FAFC]",
                  )}
                >
                  {t.label}
                  <span className="rounded-md bg-[#253244] px-1.5 text-xs tabular-nums text-[#CBD5E1]">{counts[t.id]}</span>
                </button>
              ))}
            </div>

            {tab === "active" && visible.length > 1 ? (
              <p className="flex gap-2 rounded-xl border border-sky-400/20 bg-sky-500/10 px-4 py-3 text-sm text-sky-100/90">
                <GripVertical className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
                <span className="min-w-0">
                  <span className="font-semibold text-sky-200">Drag to rank by priority.</span> Instagram allows one DM per comment. If a comment matches several automations, only the highest one sends.
                </span>
              </p>
            ) : null}

            {visible.length === 0 ? (
              <EmptyState tab={tab} connected={connected} onNew={() => setWizard({ editing: null })} />
            ) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
                {visible.map((a, i) => (
                  <li
                    key={a.id}
                    draggable={tab === "active"}
                    onDragStart={(e) => {
                      setDragId(a.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      if (!dragId) return;
                      e.preventDefault();
                      setOverId(a.id);
                    }}
                    onDragLeave={() => setOverId((o) => (o === a.id ? null : o))}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragId) void move(dragId, i);
                      setDragId(null);
                      setOverId(null);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setOverId(null);
                    }}
                    className={cn("min-w-0 transition", dragId === a.id && "opacity-50", overId === a.id && dragId !== a.id && "translate-y-0.5 [&>article]:border-[#54D045]/60")}
                  >
                    <AutomationCard
                      a={a}
                      rank={tab === "active" ? i + 1 : null}
                      busy={busy === a.id}
                      canMoveUp={tab === "active" && i > 0}
                      canMoveDown={tab === "active" && i < visible.length - 1}
                      onMove={(dir) => void move(a.id, i + dir)}
                      onEdit={() => setWizard({ editing: a })}
                      onAction={(action) => (action === "delete" ? setConfirm({ kind: "delete", automation: a }) : void act(a, action))}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {wizard && account ? (
        <AutoReplyWizard
          account={account}
          paidScopes={data?.plan.paid_scopes ?? false}
          editing={wizard.editing}
          initial={wizard.editing ? draftFrom(wizard.editing) : emptyDraft()}
          savedDestinations={savedDestinations}
          onClose={() => setWizard(null)}
          onSaved={() => {
            setWizard(null);
            setTab("active");
            void load();
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === "disconnect" ? "Disconnect Instagram?" : "Delete this auto-reply?"}
        description={
          confirm?.kind === "disconnect"
            ? "Active automations will be paused and comments won't get DMs until you reconnect."
            : "Its stats and tracked link stop working. Archive it instead to keep the history."
        }
        confirmLabel={confirm?.kind === "disconnect" ? "Disconnect" : "Delete"}
        loading={busy !== null}
        onCancel={() => setConfirm(null)}
        onConfirm={() => (confirm?.kind === "disconnect" ? void disconnect() : confirm ? void act(confirm.automation, "delete") : undefined)}
      />
    </div>
  );
}

function ConnectCard({ busy, onConnect }: { busy: boolean; onConnect: () => void }) {
  return (
    <section className="min-w-0 rounded-2xl border border-[#253244] bg-[#0B1220] p-5">
      <div className="flex min-w-0 items-start gap-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white">
          <Instagram className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-[#F8FAFC]">Connect your Instagram account</h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Needs an Instagram professional account (Business or Creator). AutoClipr only reads comments on your posts and sends the replies you set up.
          </p>
          <button
            type="button"
            onClick={onConnect}
            disabled={busy}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070B12] hover:bg-[#62dc53] disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Instagram className="h-4 w-4" />} Connect Instagram
          </button>
        </div>
      </div>
    </section>
  );
}

function AccountCard({
  account, busy, onSync, onReconnect, onDisconnect,
}: {
  account: NonNullable<Overview["account"]>;
  busy: string | null;
  onSync: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
}) {
  const status = {
    connected: { label: "Connected", cls: "border-[#54D045]/30 bg-[#54D045]/10 text-[#8fe383]" },
    disconnected: { label: "Disconnected", cls: "border-white/15 bg-white/[0.06] text-white/70" },
    token_revoked: { label: "Access revoked", cls: "border-red-400/30 bg-red-500/10 text-red-200" },
  }[account.status];
  const type = account.account_type ? account.account_type.replace(/_/g, " ").toLowerCase() : null;
  return (
    <section className="min-w-0 rounded-2xl border border-[#253244] bg-[#0B1220] p-5">
      <div className="flex min-w-0 flex-wrap items-center gap-4">
        {account.profile_picture_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- signed Instagram CDN URL
          <img src={account.profile_picture_url} alt="" className="h-12 w-12 shrink-0 rounded-full object-cover ring-2 ring-[#253244]" />
        ) : (
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#1A2739] text-[#94A3B8]"><UserRound className="h-6 w-6" /></span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <p className="truncate text-base font-semibold text-[#F8FAFC]">@{account.username ?? "instagram"}</p>
            <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", status.cls)}>{status.label}</span>
          </div>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            {type ? <span className="capitalize">{type} account · </span> : null}Last synced {timeAgo(account.last_synced_at)}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {account.status === "connected" ? (
            <button type="button" onClick={onSync} disabled={busy === "sync"} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-sm text-[#F8FAFC] hover:border-[#35445a] disabled:opacity-60">
              <RefreshCw className={cn("h-4 w-4", busy === "sync" && "animate-spin")} /> Sync
            </button>
          ) : null}
          <button type="button" onClick={onReconnect} disabled={busy === "connect"} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-sm text-[#F8FAFC] hover:border-[#35445a] disabled:opacity-60">
            <Instagram className="h-4 w-4" /> Reconnect
          </button>
          {account.status === "connected" ? (
            <button type="button" onClick={onDisconnect} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#253244] px-3 text-sm text-[#94A3B8] hover:border-red-400/40 hover:text-red-200">
              <Unplug className="h-4 w-4" /> Disconnect
            </button>
          ) : null}
        </div>
      </div>
      {account.status !== "connected" ? (
        <p className="mt-4 flex gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          Auto-replies are paused. Reconnect to resume them{account.last_error ? ` (${account.last_error})` : ""}.
        </p>
      ) : !account.webhook_subscribed || account.last_error ? (
        <p className="mt-4 flex gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          <span className="min-w-0 break-words">{account.last_error ?? "Comment notifications aren't switched on yet. Try Sync, or reconnect."}</span>
        </p>
      ) : null}
    </section>
  );
}

function UsageCard({ used, limit, resetsAt, plan }: { used: number; limit: number; resetsAt: string; plan: string }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <section className="min-w-0 rounded-2xl border border-[#253244] bg-[#0B1220] p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-[#F8FAFC]">DMs this month</p>
        <span className="rounded-full bg-[#1A2739] px-2 py-0.5 text-[11px] text-[#CBD5E1]">{plan}</span>
      </div>
      <p className="mt-2 text-2xl font-bold tabular-nums text-[#F8FAFC]">
        {formatCount(used)} <span className="text-sm font-normal text-[#64748B]">/ {formatCount(limit)}</span>
      </p>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#1A2739]" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit}>
        <div className={cn("h-full rounded-full", pct >= 90 ? "bg-amber-400" : "bg-[#54D045]")} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-xs text-[#64748B]">Resets {new Date(resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</p>
    </section>
  );
}

function Stat({ icon: Icon, label, value }: { icon: typeof Zap; label: string; value: number | string }) {
  return (
    <div className="min-w-0 rounded-xl border border-[#253244] bg-[#0B1220] p-3.5">
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-[#94A3B8]">
        <Icon className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{label}</span>
      </p>
      <p className="mt-1.5 text-xl font-bold tabular-nums text-[#F8FAFC]">{typeof value === "number" ? formatCount(value) : value}</p>
    </div>
  );
}

function EmptyState({ tab, connected, onNew }: { tab: Tab; connected: boolean; onNew: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[#253244] px-6 py-12 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#1A2739] text-[#94A3B8]"><MessageCircle className="h-6 w-6" /></span>
      <p className="text-base font-semibold text-[#F8FAFC]">
        {tab === "active" ? "No auto-replies yet" : tab === "paused" ? "Nothing paused" : "Nothing archived"}
      </p>
      {tab === "active" ? (
        <>
          <p className="max-w-sm text-sm text-[#94A3B8]">
            {connected ? "Pick a post, choose which comments to answer, and write the DM. It takes a minute." : "Connect your Instagram account to create your first auto-reply."}
          </p>
          {connected ? (
            <button type="button" onClick={onNew} className="mt-1 inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#54D045] px-4 text-sm font-semibold text-[#070B12] hover:bg-[#62dc53]">
              <Plus className="h-4 w-4" /> New auto-reply
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

const STATUS_CHIP: Record<AutomationStatus, { label: string; cls: string }> = {
  active: { label: "Live", cls: "border-[#54D045]/30 bg-[#54D045]/10 text-[#8fe383]" },
  draft: { label: "Draft", cls: "border-white/15 bg-white/[0.06] text-white/70" },
  paused: { label: "Paused", cls: "border-amber-400/30 bg-amber-500/10 text-amber-200" },
  archived: { label: "Archived", cls: "border-white/10 bg-white/[0.04] text-white/50" },
};

function AutomationCard({
  a, rank, busy, canMoveUp, canMoveDown, onMove, onEdit, onAction,
}: {
  a: Automation;
  rank: number | null;
  busy: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (dir: -1 | 1) => void;
  onEdit: () => void;
  onAction: (action: "pause" | "resume" | "archive" | "duplicate" | "delete") => void;
}) {
  const chip = STATUS_CHIP[a.status];
  const trigger = a.trigger_type === "any" ? "Any comment" : a.keywords.join(", ");
  const scope = a.media_scope === "all_media" ? "All posts" : a.media_scope === "next_media" ? (a.ig_media_id ? "Next post (picked)" : "Next post") : null;
  let host = a.destination_url;
  try {
    host = new URL(a.destination_url).hostname;
  } catch {
    /* keep the raw value */
  }
  return (
    <article className="min-w-0 rounded-2xl border border-[#253244] bg-[#0B1220] transition hover:border-[#35445a]">
      <div className="flex min-w-0 gap-3 p-4">
        {rank !== null ? (
          <div className="hidden shrink-0 cursor-grab flex-col items-center gap-1 pt-1 text-[#475569] active:cursor-grabbing sm:flex" aria-hidden>
            <GripVertical className="h-5 w-5" />
            <span className="text-[10px] tabular-nums">#{rank}</span>
          </div>
        ) : null}
        <button type="button" onClick={onEdit} className="shrink-0" aria-label="Edit automation">
          {a.media_thumbnail_url && !scope ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed Instagram CDN URL
            <img src={a.media_thumbnail_url} alt="" className="h-16 w-16 rounded-xl object-cover sm:h-20 sm:w-20" />
          ) : (
            <span className="flex h-16 w-16 items-center justify-center rounded-xl bg-[#1A2739] text-[#8fe383] sm:h-20 sm:w-20"><Instagram className="h-6 w-6" /></span>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-2">
            <p className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-semibold text-[#F8FAFC] sm:text-base">{previewDm(a.dm_text)}</p>
            <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium", chip.cls)}>{chip.label}</span>
          </div>
          <div className="mt-2 flex min-w-0 flex-wrap gap-2">
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-[#253244] px-2 py-1 text-xs text-[#CBD5E1]">
              <Link2 className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              <span className="truncate">{a.destination_label || host}</span>
            </span>
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-[#253244] px-2 py-1 text-xs text-[#CBD5E1]">
              <Zap className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
              <span className="truncate">{scope ? `${scope} · ` : ""}{trigger}</span>
            </span>
          </div>
          {a.paused_reason ? (
            <p className="mt-2 text-xs text-amber-200">Paused automatically: {a.paused_reason === "token_revoked" ? "Instagram access was revoked" : "account disconnected"}.</p>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-2 border-t border-[#1A2739] px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5 text-xs text-[#94A3B8]">
          <span className="inline-flex items-center gap-1 rounded-md bg-[#101824] px-2 py-1"><Send className="h-3.5 w-3.5" />{formatCount(a.stats.sends)} Sends</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-[#101824] px-2 py-1" title="DMs Instagram reported as seen"><Eye className="h-3.5 w-3.5" />{formatCount(a.stats.views)} Views</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-[#101824] px-2 py-1"><MousePointerClick className="h-3.5 w-3.5" />{formatCount(a.stats.clicks)} Clicks</span>
        </div>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-[#94A3B8]" /> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-[#1A2739] hover:text-[#F8FAFC]" aria-label="Automation actions">
              <MoreHorizontal className="h-5 w-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onSelect={onEdit}><Pencil className="mr-2 h-4 w-4" />Edit</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction("duplicate")}><Copy className="mr-2 h-4 w-4" />Duplicate</DropdownMenuItem>
            {a.status === "active" ? (
              <DropdownMenuItem onSelect={() => onAction("pause")}><Pause className="mr-2 h-4 w-4" />Pause</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => onAction("resume")}><Play className="mr-2 h-4 w-4" />{a.status === "draft" ? "Activate" : "Resume"}</DropdownMenuItem>
            )}
            {canMoveUp ? <DropdownMenuItem onSelect={() => onMove(-1)}><ArrowUp className="mr-2 h-4 w-4" />Move up</DropdownMenuItem> : null}
            {canMoveDown ? <DropdownMenuItem onSelect={() => onMove(1)}><ArrowDown className="mr-2 h-4 w-4" />Move down</DropdownMenuItem> : null}
            {a.status !== "archived" ? (
              <DropdownMenuItem onSelect={() => onAction("archive")}><Archive className="mr-2 h-4 w-4" />Archive</DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onAction("delete")} className="text-red-300 focus:text-red-200"><Trash2 className="mr-2 h-4 w-4" />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
}
