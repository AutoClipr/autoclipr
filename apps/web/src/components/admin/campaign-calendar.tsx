"use client";

/** Campaign calendar: month, week and list views in the admin's timezone. */

import { useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Repeat, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sheet, browserTz, fmtWhen, statusColor, statusLabel, tzShort } from "./campaign-ui";

export type CalEvent = { id: string | null; name: string; status: string; type: string; recurrence: string; at: string; projected?: boolean };

const DAY = 86400000;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const startOfWeek = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function CampaignCalendar({ events, automation, onClose, onOpen, onCreate }: {
  events: CalEvent[];
  automation: { enabled: boolean; nextRuns: string[] } | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onCreate: (date: string) => void;
}) {
  const [view, setView] = useState<"month" | "week" | "list">("month");
  const [cursor, setCursor] = useState(() => new Date());
  const tz = useMemo(browserTz, []);
  const today = ymd(new Date());

  // Upcoming weekend-offer runs that have no campaign row yet are shown as projected.
  const all = useMemo(() => {
    const existing = new Set(events.filter((e) => e.type !== "custom").map((e) => e.at.slice(0, 10)));
    const projected: CalEvent[] = automation?.enabled
      ? automation.nextRuns.filter((r) => !existing.has(r.slice(0, 10))).map((at) => ({ id: null, name: "Weekend offer (automatic)", status: "scheduled", type: "saturday_offer", recurrence: "weekly", at, projected: true }))
      : [];
    return [...events, ...projected].sort((a, b) => a.at.localeCompare(b.at));
  }, [events, automation]);

  const byDay = useMemo(() => {
    const m = new Map<string, CalEvent[]>();
    for (const e of all) {
      const k = ymd(new Date(e.at));
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [all]);

  const days = useMemo(() => {
    if (view === "week") { const s = startOfWeek(cursor); return Array.from({ length: 7 }, (_, i) => new Date(s.getTime() + i * DAY)); }
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const s = startOfWeek(first);
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(s); d.setDate(s.getDate() + i); return d; });
  }, [cursor, view]);

  const move = (n: number) => setCursor((c) => {
    const d = new Date(c);
    if (view === "week") d.setDate(d.getDate() + 7 * n);
    else d.setMonth(d.getMonth() + n, 1);
    return d;
  });

  const title = view === "week"
    ? `${fmtWhen(days[0].toISOString(), { day: "numeric", month: "short" })} – ${fmtWhen(days[6].toISOString(), { day: "numeric", month: "short", year: "numeric" })}`
    : cursor.toLocaleDateString("en-IN", { month: "long", year: "numeric" });

  const Event = ({ e }: { e: CalEvent }) => (
    <button type="button" disabled={!e.id} onClick={(ev) => { ev.stopPropagation(); if (e.id) onOpen(e.id); }}
      title={`${e.name} · ${statusLabel(e.status)} · ${fmtWhen(e.at, { hour: "numeric", minute: "2-digit" })}`}
      className={cn("flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-left text-[11px]", e.projected ? "border border-dashed border-[#263449] text-[#64748B]" : "text-[#F8FAFC] hover:brightness-125")}
      style={e.projected ? undefined : { background: `${statusColor(e.status)}26` }}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: statusColor(e.status) }} />
      {e.type !== "custom" ? <Zap className="h-3 w-3 shrink-0" /> : e.recurrence === "weekly" ? <Repeat className="h-3 w-3 shrink-0" /> : null}
      <span className="truncate">{fmtWhen(e.at, { hour: "numeric", minute: "2-digit" })} {e.name}</span>
    </button>
  );

  const upcoming = all.filter((e) => e.at >= new Date(Date.now() - 30 * DAY).toISOString());

  return (
    <Sheet title="Campaign calendar" onClose={onClose} wide>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#263449] px-5 py-3">
        <div className="flex items-center gap-2">
          {view !== "list" && (
            <>
              <button type="button" onClick={() => move(-1)} aria-label="Previous" className="rounded-md p-1.5 text-[#94A3B8] hover:bg-[#172235]"><ChevronLeft className="h-4 w-4" /></button>
              <button type="button" onClick={() => move(1)} aria-label="Next" className="rounded-md p-1.5 text-[#94A3B8] hover:bg-[#172235]"><ChevronRight className="h-4 w-4" /></button>
              <button type="button" onClick={() => setCursor(new Date())} className="h-7 rounded-md border border-[#263449] px-2 text-xs text-[#CBD5E1]">Today</button>
            </>
          )}
          <span className="text-sm font-semibold text-[#F8FAFC]">{view === "list" ? "Upcoming and recent" : title}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-[11px] text-[#64748B]">Times in {tz} ({tzShort(tz)})</span>
          <div className="inline-flex rounded-lg border border-[#263449] p-0.5" role="radiogroup" aria-label="Calendar view">
            {(["month", "week", "list"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
                className={cn("h-7 rounded-md px-2.5 text-xs capitalize", view === v ? "bg-[#172235] text-[#F8FAFC]" : "text-[#94A3B8]")}>{v}</button>
            ))}
          </div>
        </div>
      </div>

      {view === "list" ? (
        <ul className="divide-y divide-[#263449]">
          {upcoming.length === 0 && <li className="flex flex-col items-center gap-2 p-10 text-sm text-[#94A3B8]"><CalendarDays className="h-6 w-6" /> No campaigns in this window.</li>}
          {upcoming.map((e, i) => (
            <li key={`${e.id ?? "p"}-${i}`}>
              <button type="button" disabled={!e.id} onClick={() => e.id && onOpen(e.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-[#121B2B] disabled:cursor-default">
                <span className="w-28 shrink-0 text-xs text-[#94A3B8]">{fmtWhen(e.at, { weekday: "short", day: "numeric", month: "short" })}<br />{fmtWhen(e.at, { hour: "numeric", minute: "2-digit" })}</span>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: statusColor(e.status) }} />
                <span className="min-w-0 flex-1 truncate text-sm text-[#F8FAFC]">{e.name}{e.projected && <span className="ml-2 text-xs text-[#64748B]">projected</span>}</span>
                <span className="text-xs text-[#94A3B8]">{statusLabel(e.status)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="p-3">
          <div className="grid grid-cols-7 gap-px text-center text-[11px] text-[#64748B]">{WEEKDAYS.map((d) => <div key={d} className="py-1">{d}</div>)}</div>
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-[#263449] bg-[#263449]">
            {days.map((d) => {
              const k = ymd(d);
              const list = byDay.get(k) ?? [];
              const out = view === "month" && d.getMonth() !== cursor.getMonth();
              const past = k < today;
              return (
                <div key={k} role="gridcell" className={cn("group relative flex flex-col gap-1 bg-[#0B1220] p-1.5", view === "week" ? "min-h-[260px]" : "min-h-[92px]", out && "bg-[#0A101C]")}>
                  <div className="flex items-center justify-between">
                    <span className={cn("flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px]", k === today ? "bg-[#54D045] font-semibold text-[#070D1A]" : out ? "text-[#334155]" : "text-[#94A3B8]")}>{d.getDate()}</span>
                    {!past && (
                      <button type="button" onClick={() => onCreate(k)} aria-label={`Schedule a campaign on ${k}`}
                        className="rounded p-0.5 text-[#64748B] opacity-0 hover:bg-[#172235] hover:text-[#54D045] focus:opacity-100 group-hover:opacity-100">
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {list.slice(0, view === "week" ? 12 : 3).map((e, i) => <Event key={`${e.id ?? "p"}-${i}`} e={e} />)}
                  {view === "month" && list.length > 3 && <span className="px-1 text-[10px] text-[#64748B]">+{list.length - 3} more</span>}
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-[#64748B]">Click a future day&apos;s + to schedule a campaign there. Dashed entries are upcoming automatic weekend-offer runs.</p>
        </div>
      )}
    </Sheet>
  );
}
