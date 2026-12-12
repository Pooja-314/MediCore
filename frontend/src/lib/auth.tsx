"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api, tokenStore } from "./api";

export type Role = "PATIENT" | "RECEPTIONIST" | "DOCTOR" | "NURSE" | "LAB_TECHNICIAN" | "BILLING_OFFICER" | "ADMIN";
export interface Me {
  id: string;
  email: string;
  role: Role;
  name: string;
  patientId?: string;
  doctorId?: string;
  permissions: string[];
}

interface AuthCtx {
  user: Me | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  can: (perm: string) => boolean;
}
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const qc = useQueryClient();

  const loadMe = useCallback(async () => {
    if (!tokenStore.get()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      setUser(await api<Me>("/auth/me"));
    } catch {
      tokenStore.clear();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMe();
    const onLogout = () => {
      setUser(null);
      qc.clear();
      router.replace("/login?expired=1");
    };
    window.addEventListener("medicore:logout", onLogout);
    return () => window.removeEventListener("medicore:logout", onLogout);
  }, [loadMe, qc, router]);

  const login = async (email: string, password: string) => {
    const r = await api<{ token: string; refreshToken?: string }>("/auth/login", { method: "POST", body: { email, password } });
    tokenStore.setSession(r);
    setLoading(true);
    await loadMe();
  };
  const logout = () => {
    // Best effort server-side sign-out (revokes this access token and its refresh family).
    const refreshToken = tokenStore.getRefresh() ?? undefined;
    if (tokenStore.get()) void api("/auth/logout", { method: "POST", body: { refreshToken } }).catch(() => undefined);
    tokenStore.clear();
    setUser(null);
    qc.clear();
    router.replace("/login");
  };
  const can = (p: string) => !!user?.permissions.includes(p);
  return <Ctx.Provider value={{ user, loading, login, logout, can }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth must be used inside AuthProvider");
  return c;
}
