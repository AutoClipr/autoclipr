"use client";

import { createContext, useContext } from "react";

/** The signed-in admin, as resolved by the API (GET /admin/me). */
export type AdminMe = {
  email: string;
  role: "super_admin" | "admin" | "support" | "analyst" | "finance";
  roleLabel: string;
  permissions: string[];
  isOwner: boolean;
  memberId: string | null;
  aal: string | null;
  mfaEnabled: boolean;
  require2fa: boolean;
};

const Ctx = createContext<AdminMe | null>(null);

export function AdminMeProvider({ me, children }: { me: AdminMe; children: React.ReactNode }) {
  return <Ctx.Provider value={me}>{children}</Ctx.Provider>;
}

export function useAdminMe(): AdminMe | null {
  return useContext(Ctx);
}

export const can = (me: AdminMe | null, perm?: string) => !perm || !!me?.permissions.includes(perm);
