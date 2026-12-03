import type { Metadata } from "next";
import { AiUsageDashboard } from "@/components/admin/ai-usage-dashboard";

export const metadata: Metadata = { title: "AI Usage" };

export default function AiUsagePage() {
  return <AiUsageDashboard />;
}
