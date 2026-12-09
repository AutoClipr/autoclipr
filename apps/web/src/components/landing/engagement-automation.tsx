"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "framer-motion";
import { Check, Facebook, Instagram, MessageCircle, Send, Sparkles, Youtube, Zap } from "lucide-react";
import { Reveal } from "@/components/ui/motion";
import { CroppedLoop } from "@/components/landing/feature-showcase";

/**
 * "Your social media engagement — now on autopilot": a looping, code-drawn
 * demo of comment → keyword match → automated reply. Built from DOM + CSS
 * rather than a video file, so it weighs nothing, stays sharp at every size,
 * pauses off-screen and shows a static end state under reduced motion.
 *
 * Only Instagram comment-to-DM is live today; Facebook and YouTube are
 * labelled "Soon" so the demo never claims more than the product does.
 */

const GREEN = "#54D045";

/** Stages of one loop and how long each is shown (ms). ~13.5 s in total. */
const STAGES = [
  { key: "comment", ms: 2600 },
  { key: "detect", ms: 2200 },
  { key: "match", ms: 2600 },
  { key: "reply", ms: 3300 },
  { key: "done", ms: 2800 },
] as const;
type Stage = (typeof STAGES)[number]["key"];
const order = (s: Stage) => STAGES.findIndex((x) => x.key === s);

function useLoop(active: boolean, still: boolean): Stage {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!active || still) return;
    const t = setTimeout(() => setI((n) => (n + 1) % STAGES.length), STAGES[i].ms);
    return () => clearTimeout(t);
  }, [i, active, still]);
  return still ? "done" : STAGES[i].key;
}

const PLATFORMS = [
  { name: "Instagram", Logo: Instagram, bg: "bg-gradient-to-br from-fuchsia-500 via-pink-500 to-orange-400", live: true },
  { name: "Facebook", Logo: Facebook, bg: "bg-blue-600", live: false },
  { name: "YouTube", Logo: Youtube, bg: "bg-red-600", live: false },
];

/* ─── Shared bits ───────────────────────────────────────────────────────── */

function Panel({ children, lit }: { children: ReactNode; lit: boolean }) {
  return (
    <div
      className="relative min-h-[19rem] flex-1 rounded-2xl border bg-white/[0.03] p-4 backdrop-blur transition-[border-color,box-shadow] duration-500 sm:p-5"
      style={{
        borderColor: lit ? `${GREEN}80` : "rgba(255,255,255,0.1)",
        boxShadow: lit ? `0 0 40px -12px ${GREEN}` : "none",
      }}
    >
      {children}
    </div>
  );
}

function StepTitle({ n, title, sub }: { n: number; title: string; sub: string }) {
  return (
    <div className="mt-4">
      <h3 className="flex items-center gap-2 text-lg font-semibold text-white">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 text-xs">{n}</span>
        {title}
      </h3>
      <p className="mt-1 text-sm text-white/50">{sub}</p>
    </div>
  );
}

function Avatar({ letter, className = "" }: { letter: string; className?: string }) {
  return (
    <span
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-black ${className}`}
      style={{ background: "linear-gradient(135deg,#fcd34d,#ec4899)" }}
    >
      {letter}
    </span>
  );
}

/* ─── Stage 1: the post and the incoming comment ────────────────────────── */

function CommentPanel({ stage }: { stage: Stage }) {
  const arrived = order(stage) >= order("comment");
  return (
    <Panel lit={stage === "comment"}>
      <div className="flex items-center gap-2">
        <span className={`flex h-7 w-7 items-center justify-center rounded-full ${PLATFORMS[0].bg}`}>
          <Instagram className="h-3.5 w-3.5 text-white" />
        </span>
        <span className="text-sm font-medium text-white">your_brand</span>
        <span className="ml-auto text-[11px] text-white/40">Reel</span>
      </div>
      <div className="relative mt-3 aspect-[16/10] overflow-hidden rounded-xl bg-[#0b1a24]">
        <CroppedLoop name="talking-head" className="absolute inset-0 h-full w-full" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" aria-hidden />
        <p className="absolute inset-x-3 bottom-3 text-[13px] font-semibold leading-snug text-white">
          Comment <span style={{ color: GREEN }}>GUIDE</span> and I&apos;ll DM you the free roadmap 👇
        </p>
      </div>
      <div className="mt-3 min-h-[3.25rem]">
        <AnimatePresence mode="wait">
          {arrived && (
            <motion.div
              key="c"
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ type: "spring", stiffness: 260, damping: 22 }}
              className="flex items-start gap-2 rounded-xl border border-white/10 bg-white/[0.06] p-2.5"
            >
              <Avatar letter="S" />
              <div className="min-w-0">
                <p className="text-[12px] text-white">
                  <span className="font-semibold">sophia.codes</span> GUIDE please 🙌
                </p>
                <p className="text-[10px] text-white/40">just now · Reply</p>
              </div>
              <span className="ml-auto rounded bg-yellow-400 px-1 text-[9px] font-bold text-black">New</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Panel>
  );
}

/* ─── Stage 2: AutoClipr detects and matches ────────────────────────────── */

function MatchPanel({ stage }: { stage: Stage }) {
  const idx = order(stage);
  const detecting = stage === "detect";
  const matched = idx >= order("match");
  return (
    <Panel lit={detecting || stage === "match"}>
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full" style={{ background: `${GREEN}26` }}>
          <Sparkles className="h-3.5 w-3.5" style={{ color: GREEN }} />
        </span>
        <span className="text-sm font-medium text-white">AutoClipr</span>
        <span className="ml-auto flex items-center gap-1.5 text-[11px] text-white/50">
          <span className="relative flex h-2 w-2">
            {detecting && <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75" style={{ background: GREEN }} />}
            <span className="relative inline-flex h-2 w-2 rounded-full" style={{ background: GREEN }} />
          </span>
          {detecting ? "Analyzing…" : "Listening"}
        </span>
      </div>

      <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px] leading-relaxed text-white/70">
        <p className="text-white/40">comment</p>
        <p className="truncate text-white">&ldquo;GUIDE please 🙌&rdquo;</p>
        {detecting && (
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
            <motion.div
              className="h-full rounded-full"
              style={{ background: GREEN }}
              initial={{ width: "0%" }}
              animate={{ width: "100%" }}
              transition={{ duration: 1.8, ease: "easeInOut" }}
            />
          </div>
        )}
      </div>

      <p className="mt-3 text-[11px] uppercase tracking-wide text-white/40">Keywords</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {["GUIDE", "LINK", "FREE"].map((k) => {
          const hit = matched && k === "GUIDE";
          return (
            <motion.span
              key={k}
              animate={hit ? { scale: [1, 1.12, 1] } : { scale: 1 }}
              transition={{ duration: 0.5 }}
              className="rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                borderColor: hit ? GREEN : "rgba(255,255,255,0.15)",
                color: hit ? "#050B14" : "rgba(255,255,255,0.7)",
                background: hit ? GREEN : "transparent",
              }}
            >
              {k}
            </motion.span>
          );
        })}
      </div>
      <div className="mt-3 flex min-h-[1.5rem] items-center gap-1.5 text-[12px]">
        {matched && (
          <motion.span initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} className="flex items-center gap-1.5 text-white">
            <Zap className="h-3.5 w-3.5" style={{ color: GREEN }} /> Rule &ldquo;Free roadmap&rdquo; triggered
          </motion.span>
        )}
      </div>
    </Panel>
  );
}

/* ─── Stage 3: the automated replies ────────────────────────────────────── */

function ReplyPanel({ stage }: { stage: Stage }) {
  const idx = order(stage);
  const sending = stage === "reply";
  const done = idx >= order("done");
  return (
    <Panel lit={sending || done}>
      <div className="flex items-center gap-2">
        <Avatar letter="S" />
        <span className="text-sm font-medium text-white">sophia.codes</span>
        <span className="ml-auto text-[11px] text-white/40">Direct message</span>
      </div>

      <div className="mt-3 min-h-[8.5rem] space-y-2">
        {sending && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex w-14 gap-1 rounded-2xl bg-white/10 px-3 py-2">
            {[0, 1, 2].map((d) => (
              <motion.span
                key={d}
                className="h-1.5 w-1.5 rounded-full bg-white/70"
                animate={{ opacity: [0.3, 1, 0.3] }}
                transition={{ duration: 0.9, repeat: Infinity, delay: d * 0.15 }}
              />
            ))}
          </motion.div>
        )}
        {done && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 240, damping: 20 }}
            className="ml-auto max-w-[92%] rounded-2xl rounded-br-md p-3 text-[12px] leading-snug text-[#050B14]"
            style={{ background: GREEN }}
          >
            Hey Sophia! 👋 Here&apos;s the free roadmap you asked for.
            <span className="mt-2 flex items-center justify-center gap-1 rounded-lg bg-[#050B14] py-1.5 text-[11px] font-semibold text-white">
              Open the roadmap <Send className="h-3 w-3" />
            </span>
          </motion.div>
        )}
        {done && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
            className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[11px] text-white/80"
          >
            <MessageCircle className="h-3.5 w-3.5 text-white/50" />
            Public reply: &ldquo;Sent you a DM! 📩&rdquo;
          </motion.div>
        )}
      </div>

      <div className="mt-2 flex min-h-[1.5rem] flex-wrap gap-1.5">
        {done &&
          ["DM delivered", "Replied"].map((t, i) => (
            <motion.span
              key={t}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: 0.6 + i * 0.15 }}
              className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{ background: `${GREEN}26`, color: GREEN }}
            >
              <Check className="h-3 w-3" /> {t}
            </motion.span>
          ))}
      </div>
    </Panel>
  );
}

/* ─── Mobile: one compact row, like the workflow section ────────────────── */

function MiniArrow() {
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15" aria-hidden>
      <Zap className="h-3 w-3 text-white" />
    </span>
  );
}

function MiniStep({ visual, title }: { visual: ReactNode; title: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center">
      <div className="flex h-28 items-center justify-center">{visual}</div>
      <p className="mt-3 text-center text-[11px] font-semibold leading-tight text-white">{title}</p>
    </div>
  );
}

function CompactRow({ stage }: { stage: Stage }) {
  const idx = order(stage);
  const matched = idx >= order("match");
  const done = idx >= order("done");
  return (
    <div className="relative flex items-start gap-1 md:hidden">
      <MiniStep
        title="Auto detection"
        visual={
          <div className="relative h-28 w-16 overflow-hidden rounded-xl border border-white/10 shadow-xl shadow-black/50">
            <CroppedLoop name="talking-head" region={{ x: 0.34, y: 0, w: 0.316, h: 1 }} className="h-full w-full" />
            <span className="absolute inset-x-1 bottom-1.5 flex items-center gap-1 rounded-md bg-white px-1 py-0.5 text-[7px] font-semibold text-black shadow">
              <Instagram className="h-2.5 w-2.5 shrink-0 text-pink-500" /> GUIDE 🙌
            </span>
          </div>
        }
      />
      <div className="flex h-28 items-center">
        <MiniArrow />
      </div>
      <MiniStep
        title="Smart triggers"
        visual={
          <div className="flex h-28 w-20 flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04]">
            <Sparkles className="h-4 w-4" style={{ color: GREEN }} />
            {["GUIDE", "LINK"].map((k) => {
              const hit = matched && k === "GUIDE";
              return (
                <span
                  key={k}
                  className="rounded-full border px-2 text-[8px] font-semibold transition-colors duration-300"
                  style={{
                    borderColor: hit ? GREEN : "rgba(255,255,255,0.15)",
                    background: hit ? GREEN : "transparent",
                    color: hit ? "#050B14" : "rgba(255,255,255,0.7)",
                  }}
                >
                  {k}
                </span>
              );
            })}
          </div>
        }
      />
      <div className="flex h-28 items-center">
        <MiniArrow />
      </div>
      <MiniStep
        title="Auto replies"
        visual={
          <div className="flex h-28 w-20 flex-col justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] p-1.5">
            <span
              className="rounded-lg rounded-br-sm p-1.5 text-[8px] font-medium leading-tight text-[#050B14] transition-opacity duration-500"
              style={{ background: GREEN, opacity: done ? 1 : 0.25 }}
            >
              Here&apos;s your free roadmap 👋
            </span>
            <span
              className="flex items-center justify-center gap-0.5 rounded-full text-[8px] font-semibold transition-opacity duration-500"
              style={{ color: GREEN, opacity: done ? 1 : 0 }}
            >
              <Check className="h-2.5 w-2.5" /> Sent
            </span>
          </div>
        }
      />
    </div>
  );
}

/* ─── Section ───────────────────────────────────────────────────────────── */

export function EngagementAutomation() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-15% 0px" });
  const still = useReducedMotion() ?? false;
  const stage = useLoop(inView, still);

  return (
    <section id="auto-reply" className="relative scroll-mt-16 px-4 py-10 sm:px-6 sm:py-24">
      <div className="mx-auto max-w-6xl">
        <Reveal className="mb-12 text-center">
          <p className="section-label-white mx-auto mb-4">Engagement automation</p>
          <h2 className="mx-auto max-w-4xl text-3xl font-bold tracking-tight text-white sm:text-5xl">
            Your social media engagement — now
            <br className="hidden sm:block" /> on autopilot
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-balance text-white/55 sm:text-lg">
            From comments to conversations. AutoClipr replies to the right comments with the right link, while you focus
            on growing your audience.
          </p>
        </Reveal>

        <Reveal>
          <div
            ref={ref}
            className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#050B14] px-4 py-8 sm:px-10 sm:py-12"
          >
            <div
              className="pointer-events-none absolute inset-0"
              style={{ background: `radial-gradient(55% 70% at 50% 40%, ${GREEN}1f, transparent 70%)` }}
              aria-hidden
            />

            {/* Platforms */}
            <div className="relative mb-8 flex flex-wrap items-center justify-center gap-2">
              {PLATFORMS.map(({ name, Logo, bg, live }) => (
                <span
                  key={name}
                  className={`flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] py-1 pl-1 pr-3 text-xs text-white ${live ? "" : "opacity-60"}`}
                >
                  <span className={`flex h-6 w-6 items-center justify-center rounded-full ${bg}`}>
                    <Logo className="h-3 w-3 text-white" />
                  </span>
                  {name}
                  <span
                    className="rounded-full px-1.5 text-[10px] font-semibold"
                    style={live ? { background: `${GREEN}26`, color: GREEN } : { background: "rgba(255,255,255,0.1)", color: "rgba(255,255,255,0.6)" }}
                  >
                    {live ? "Live" : "Soon"}
                  </span>
                </span>
              ))}
            </div>

            {/* Desktop: 3 columns · tablet: 2 columns · mobile: stacked */}
            <CompactRow stage={stage} />

            <div className="relative hidden gap-8 md:grid md:grid-cols-2 lg:grid-cols-3 lg:gap-6">
              <div className="flex flex-col">
                <CommentPanel stage={stage} />
                <StepTitle n={1} title="Auto detection" sub="Every new comment on your posts and Reels, the moment it lands." />
              </div>
              <div className="flex flex-col">
                <MatchPanel stage={stage} />
                <StepTitle n={2} title="Smart triggers" sub="Matches your keywords, or any comment, and picks the right rule." />
              </div>
              <div className="flex flex-col md:col-span-2 md:mx-auto md:w-1/2 lg:col-span-1 lg:mx-0 lg:w-auto">
                <ReplyPanel stage={stage} />
                <StepTitle n={3} title="Auto replies" sub="One private DM with your link, plus an optional public reply." />
              </div>
            </div>

            <p className="relative mt-10 border-t border-white/10 pt-5 text-center text-[11px] text-white/35">
              Demo. Replies follow each platform&apos;s API permissions, messaging windows and policies. YouTube supports
              public comment replies, not private DMs.
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
