import { randomInt } from "crypto";
export function generateMrn() {
  const d = new Date();
  return `MRN-${d.getUTCFullYear()}${String(randomInt(0, 1e6)).padStart(6, "0")}`;
}

const DEMOGRAPHIC_FIELDS = {
  id: true,
  mrn: true,
  firstName: true,
  lastName: true,
  dateOfBirth: true,
  gender: true,
  phone: true,
  email: true,
  address: true,
  bloodGroup: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
  createdAt: true,
  updatedAt: true,
} as const;
export const patientSelect = DEMOGRAPHIC_FIELDS;
