import { Activity, BarChart3, BookOpen, Bot, Building2, CalendarDays, ClipboardList, CreditCard, FileCheck2, FlaskConical, LayoutDashboard, Pill, ScrollText, Settings, Stethoscope, Users } from "lucide-react";

export const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, perm: "dashboard:read" },
  { href: "/patients", label: "Patients", icon: Users, perm: "patient:read", hideFor: ["PATIENT"] },
  { href: "/doctors", label: "Doctors", icon: Stethoscope, perm: "doctor:read" },
  { href: "/departments", label: "Departments", icon: Building2, perm: "department:read" },
  { href: "/appointments", label: "Appointments", icon: CalendarDays, perm: "appointment:read" },
  { href: "/encounters", label: "Encounters", icon: ClipboardList, perm: "encounter:read" },
  { href: "/prescriptions", label: "Prescriptions", icon: Pill, perm: "prescription:read" },
  { href: "/laboratory", label: "Laboratory", icon: FlaskConical, perm: "lab:read" },
  { href: "/billing", label: "Billing", icon: CreditCard, perm: "invoice:read" },
  { href: "/consent", label: "Consent", icon: FileCheck2, perm: "consent:read" },
  { href: "/audit-logs", label: "Audit Logs", icon: ScrollText, perm: "audit:read" },
  { href: "/analytics", label: "Analytics", icon: BarChart3, perm: "analytics:read" },
  { href: "/ai-assistant", label: "AI Assistant", icon: Bot, perm: "ai:use" },
  { href: "/knowledge", label: "Knowledge Base", icon: BookOpen, perm: "knowledge:read" },
  { href: "/settings", label: "Settings", icon: Settings, perm: "dashboard:read" },
] as const;

export const BrandIcon = Activity;
