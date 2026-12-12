import type { RoleName } from "@prisma/client";

/**
 * Least-privilege permission matrix. Route-level checks use these permissions;
 * record-level checks (which patient, which doctor) live in modules/access.
 */
export const PERMISSIONS = {
  "patient:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "patient:create": ["RECEPTIONIST", "ADMIN"],
  "patient:update": ["RECEPTIONIST", "ADMIN", "PATIENT"],
  "patient:delete": ["ADMIN"],
  "doctor:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "doctor:manage": ["ADMIN"],
  "department:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "department:manage": ["ADMIN"],
  "staff:read": ["ADMIN"],
  "staff:manage": ["ADMIN"],
  "appointment:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "ADMIN"],
  "appointment:manage": ["RECEPTIONIST", "ADMIN", "PATIENT"],
  "appointment:checkin": ["RECEPTIONIST", "NURSE", "ADMIN"],
  "waitlist:manage": ["RECEPTIONIST", "ADMIN"],
  "encounter:read": ["PATIENT", "DOCTOR", "NURSE"],
  "encounter:manage": ["DOCTOR"],
  "encounter:vitals": ["DOCTOR", "NURSE"],
  "diagnosis:manage": ["DOCTOR"],
  "prescription:read": ["PATIENT", "DOCTOR", "NURSE"],
  "prescription:manage": ["DOCTOR"],
  "medication:read": ["DOCTOR", "NURSE"],
  "lab:read": ["PATIENT", "DOCTOR", "NURSE", "LAB_TECHNICIAN"],
  "lab:order": ["DOCTOR"],
  "lab:process": ["LAB_TECHNICIAN"],
  "invoice:read": ["PATIENT", "BILLING_OFFICER", "ADMIN"],
  "invoice:manage": ["BILLING_OFFICER"],
  "payment:manage": ["BILLING_OFFICER"],
  "consent:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "ADMIN"],
  "consent:manage": ["PATIENT", "RECEPTIONIST", "ADMIN"],
  "audit:read": ["ADMIN"],
  "analytics:read": ["ADMIN", "DOCTOR", "NURSE", "RECEPTIONIST", "LAB_TECHNICIAN", "BILLING_OFFICER"],
  "dashboard:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "fhir:read": ["DOCTOR", "NURSE", "ADMIN"],
  "fhir:export": ["DOCTOR", "ADMIN"],
  "ai:use": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "agent:booking": ["RECEPTIONIST", "ADMIN", "PATIENT"],
  "notification:read": ["ADMIN", "RECEPTIONIST"],
  "knowledge:read": ["PATIENT", "RECEPTIONIST", "DOCTOR", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"],
  "knowledge:manage": ["ADMIN"],
} as const satisfies Record<string, readonly RoleName[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: RoleName, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly RoleName[]).includes(role);
}

export function permissionsFor(role: RoleName): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));
}
