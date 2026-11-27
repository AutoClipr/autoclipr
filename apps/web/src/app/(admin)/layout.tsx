import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AdminShell } from "@/components/admin/admin-shell";
import type { AdminMe } from "@/components/admin/admin-context";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s — AutoClipr Admin" },
  robots: { index: false, follow: false },
};

const API = `${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080"}/api/v1`;

/** Ask the API who this admin is: role and permissions come from the server, never the client. */
async function fetchMe(token: string): Promise<{ me: AdminMe | null; status: number }> {
  try {
    const res = await fetch(`${API}/admin/me`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!res.ok) return { me: null, status: res.status };
    return { me: (await res.json()).data as AdminMe, status: 200 };
  } catch {
    return { me: null, status: 0 };
  }
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) redirect("/login?redirect=/admin");

  const { me, status } = await fetchMe(session.access_token);
  if (status === 401 || status === 403) redirect("/dashboard");

  if (!me) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0B1120] p-6 text-center">
        <div>
          <p className="text-sm font-medium text-[#F8FAFC]">The admin panel couldn&apos;t reach the API.</p>
          <p className="mt-1 text-xs text-[#94A3B8]">Refresh the page to try again.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B1120]">
      <AdminShell me={me}>{children}</AdminShell>
    </div>
  );
}
