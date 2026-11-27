"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { EmptyState, Panel, Skeleton } from "./ui";
import { adminApi, type AuditEntry } from "./team-api";
import { AuditList } from "./admin-member-detail";

/** Admin-management actions from the append-only admin_audit_log (read-only). */
export function AdminActionsLog() {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    adminApi<AuditEntry[]>("/admin/team/audit?limit=200").then(setRows).catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't load admin actions."));
  }, []);

  const shown = rows ? (all ? rows : rows.slice(0, 8)) : [];
  return (
    <Panel title="Admin actions" subtitle="Invitations, role changes, suspensions and security changes · append-only">
      {error ? <p className="text-sm text-[#F87171]">{error}</p>
        : !rows ? <Skeleton className="h-32" />
        : rows.length === 0 ? <EmptyState icon={ShieldCheck} title="No admin actions recorded yet" />
        : (
          <>
            <AuditList entries={shown} />
            {rows.length > 8 && (
              <button type="button" onClick={() => setAll((a) => !a)} className="mt-4 text-xs font-medium text-[#8fe383] hover:underline">
                {all ? "Show fewer" : `Show all ${rows.length}`}
              </button>
            )}
          </>
        )}
    </Panel>
  );
}
