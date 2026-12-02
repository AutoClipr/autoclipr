import type { Metadata } from "next";
import { ContentDashboard } from "@/components/admin/content-dashboard";

export const metadata: Metadata = { title: "Videos & Clips" };

export default function VideosPage() {
  return <ContentDashboard />;
}
