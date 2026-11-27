import type { Metadata } from "next";
import { TeamManager } from "@/components/admin/team-manager";

export const metadata: Metadata = { title: "Admin Team" };

export default function TeamPage() {
  return <TeamManager />;
}
