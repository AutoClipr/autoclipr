import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, CalendarClock, Coins, RefreshCcw, Sparkles, Wand2, Zap } from "lucide-react";
import { MarketingHero } from "@/components/marketing/marketing-hero";
import { JsonLd } from "@/components/seo/json-ld";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { FALLBACK_PLANS as PLANS } from "@/lib/plans";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "How Credits Work — AutoClipr Pricing Explained",
  description:
    "How AutoClipr credits work: monthly credits per plan, what clips, AI hooks and video enhancements cost, automatic refunds, and what happens at renewal.",
  path: "/credits",
  keywords: ["AutoClipr credits", "how credits work", "AI clip credits", "AutoClipr pricing explained", "credits per clip"],
});

/** Mirrors apps/api/src/common/hook-templates.ts and enhancements.ts. */
const HOOKS = [
  { name: "Viral hook", note: "Animated opener that stops the scroll", credits: 2 },
  { name: "Headline", note: "Static title card at the top of the clip", credits: 1 },
];
const PAID_FX = [
  { name: "Voice dubbing", perMinute: 10 },
  { name: "Auto SFX", perMinute: 7 },
  { name: "Motion graphics", perMinute: 6 },
  { name: "Enhance audio", perMinute: 6 },
];
const FREE_FX = ["AI emojis", "Speech cleanup", "Auto zoom", "Auto transitions", "Colour correction", "Caption translation"];

const FAQS = [
  {
    q: "Do unused credits roll over to next month?",
    a: "No. When your plan renews, your balance is set to that plan's monthly amount. Unused credits from the previous period don't carry over.",
  },
  {
    q: "When are credits taken?",
    a: "When you start a job, before processing begins. You see the total on the Create page before you confirm, so there are no surprises.",
  },
  {
    q: "Do I get credits back if something fails?",
    a: "Yes, automatically. If a job fails, if the video is longer than your plan allows, or if an AI hook can't be rendered, the credits for that part are returned to your balance.",
  },
  {
    q: "Why was I charged more for enhancements than I used?",
    a: "Enhancements are reserved at the longest clip length you allowed. Once the real clip lengths are known, the difference is refunded automatically, so you only pay for the minutes your clips actually use.",
  },
  {
    q: "What happens to my credits when I upgrade?",
    a: "Your balance is set to the new plan's monthly credits as soon as the upgrade is active.",
  },
  {
    q: "How do I get more credits?",
    a: "Upgrade to a bigger plan from the Add credits button in the app. Promo codes can also add bonus credits when a campaign is running.",
  },
];

const inr = (cents: number) => `₹${(cents / 100).toLocaleString("en-IN")}`;

export default function CreditsPage() {
  return (
    <>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: FAQS.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
        }}
      />
      <div className="relative isolate">
        <MarketingHero
          label="Credits"
          title="How credits work"
          description="Every plan comes with monthly credits. You spend them on clips and the AI extras you choose, see the total before you start, and get them back automatically if anything fails."
          icon={<Coins className="h-5 w-5 text-emerald-300" />}
        />
      </div>

      <div className="mx-auto max-w-5xl space-y-16 px-4 pb-24 sm:px-6">
        {/* Three-point summary */}
        <section className="grid gap-4 md:grid-cols-3">
          {[
            { icon: Zap, title: "Pay per clip", body: "Each clip has a base cost. AI hooks and enhancements add to it only when you turn them on." },
            { icon: Sparkles, title: "See it first", body: "The Create page shows the exact total before you confirm. Nothing is charged until you start." },
            { icon: RefreshCcw, title: "Automatic refunds", body: "Failed jobs, oversized videos and hooks that can't render are refunded to your balance." },
          ].map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
              <span className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-emerald-400/25 bg-emerald-500/15">
                <Icon className="h-5 w-5 text-emerald-300" />
              </span>
              <h2 className="text-lg font-bold text-white">{title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/55">{body}</p>
            </div>
          ))}
        </section>

        {/* Plans */}
        <section>
          <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Monthly credits by plan</h2>
          <p className="mt-2 text-sm text-white/55">Your balance is set to your plan&apos;s amount when it starts and at each renewal.</p>
          <div className="mt-6 overflow-hidden rounded-3xl border border-white/10">
            <table className="w-full text-left text-sm">
              <thead className="bg-white/[0.04] text-xs uppercase tracking-wider text-white/45">
                <tr><th className="px-5 py-3">Plan</th><th className="px-5 py-3">Credits / month</th><th className="hidden px-5 py-3 sm:table-cell">Typical clips</th><th className="px-5 py-3">Price</th></tr>
              </thead>
              <tbody>
                {PLANS.map((p) => (
                  <tr key={p.id} className="border-t border-white/[0.06]">
                    <td className="px-5 py-4 font-semibold text-white">{p.name}</td>
                    <td className="px-5 py-4 tabular-nums text-emerald-300">{p.credits_per_month.toLocaleString("en-IN")}</td>
                    <td className="hidden px-5 py-4 tabular-nums text-white/60 sm:table-cell">{p.estimated_clips[0]}–{p.estimated_clips[1]}</td>
                    <td className="px-5 py-4 text-white/60">{p.price_cents === 0 ? "Free" : `${inr(p.price_cents)}/mo`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-white/40">Typical clips is an estimate; the real number depends on which extras you turn on.</p>
        </section>

        {/* Costs */}
        <section className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
            <h2 className="flex items-center gap-2 text-xl font-bold text-white"><Wand2 className="h-5 w-5 text-emerald-300" />AI hooks</h2>
            <p className="mt-1 text-sm text-white/55">Added per clip, on Creator plans and above.</p>
            <ul className="mt-5 space-y-3">
              {HOOKS.map((h) => (
                <li key={h.name} className="flex items-center justify-between gap-4 rounded-2xl bg-white/[0.03] px-4 py-3">
                  <span><span className="block font-medium text-white">{h.name}</span><span className="text-xs text-white/45">{h.note}</span></span>
                  <span className="shrink-0 text-sm font-semibold text-emerald-300">+{h.credits} per clip</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
            <h2 className="flex items-center gap-2 text-xl font-bold text-white"><Sparkles className="h-5 w-5 text-emerald-300" />Video enhancements</h2>
            <p className="mt-1 text-sm text-white/55">Charged per started minute of each clip.</p>
            <ul className="mt-5 space-y-2">
              {PAID_FX.map((f) => (
                <li key={f.name} className="flex items-center justify-between rounded-2xl bg-white/[0.03] px-4 py-2.5 text-sm">
                  <span className="text-white">{f.name}</span>
                  <span className="font-semibold text-emerald-300">{f.perMinute} / min</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-white/40">No extra credits</p>
            <p className="mt-1.5 text-sm text-white/60">{FREE_FX.join(" · ")}</p>
            <p className="mt-3 text-xs text-white/40">Some enhancements need a paid plan. A 45-second clip counts as 1 minute, a 75-second clip as 2.</p>
          </div>
        </section>

        {/* Worked example */}
        <section className="rounded-3xl border border-emerald-400/20 bg-emerald-500/[0.05] p-6 sm:p-8">
          <h2 className="text-xl font-bold text-white">Example</h2>
          <p className="mt-2 text-sm leading-relaxed text-white/65">
            You make <strong className="text-white">5 clips</strong> of about <strong className="text-white">50 seconds</strong> each, with a{" "}
            <strong className="text-white">viral hook</strong> and <strong className="text-white">Enhance audio</strong>. On top of the base
            clip cost, hooks add 5 × 2 = <strong className="text-white">10 credits</strong>, and Enhance audio adds 5 clips × 1 minute × 6 ={" "}
            <strong className="text-white">30 credits</strong>. If you allowed clips up to 90 seconds, 2 minutes per clip are reserved first and
            the unused minutes come back to your balance once the clips are made.
          </p>
        </section>

        {/* Renewal */}
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
            <h2 className="flex items-center gap-2 text-lg font-bold text-white"><CalendarClock className="h-5 w-5 text-emerald-300" />At renewal</h2>
            <p className="mt-2 text-sm leading-relaxed text-white/55">Your balance is set to your plan&apos;s monthly credits. Unused credits don&apos;t roll over.</p>
          </div>
          <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
            <h2 className="flex items-center gap-2 text-lg font-bold text-white"><Coins className="h-5 w-5 text-emerald-300" />Need more?</h2>
            <p className="mt-2 text-sm leading-relaxed text-white/55">Upgrade from the <span className="text-white">Add credits</span> button in the app. The new plan&apos;s credits apply as soon as it&apos;s active.</p>
          </div>
        </section>

        {/* FAQ */}
        <section>
          <h2 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Credit questions</h2>
          <Accordion type="single" collapsible className="mt-6">
            {FAQS.map((f) => (
              <AccordionItem key={f.q} value={f.q}>
                <AccordionTrigger className="text-left text-white">{f.q}</AccordionTrigger>
                <AccordionContent className="text-white/60">{f.a}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>

        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="gradient" size="lg" asChild><Link href="/pricing">See plans <ArrowRight className="h-4 w-4" /></Link></Button>
          <Button variant="outline" size="lg" asChild><Link href="/register?redirect=%2Fcreate">Start free</Link></Button>
        </div>
      </div>
    </>
  );
}
