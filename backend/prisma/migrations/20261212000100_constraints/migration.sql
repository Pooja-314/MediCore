-- Database-level business constraints that Prisma's schema language cannot express.

-- 1) Prevent overlapping active appointments for the same doctor (race-condition safe).
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Appointment"
  ADD CONSTRAINT "appointments_time_order" CHECK ("endTime" > "startTime");

ALTER TABLE "Appointment"
  ADD CONSTRAINT "appointments_no_overlap"
  EXCLUDE USING gist (
    "doctorId" WITH =,
    tstzrange("startTime", "endTime", '[)') WITH &&
  ) WHERE ("status" IN ('SCHEDULED', 'CONFIRMED', 'CHECKED_IN'));

-- 2) Monetary sanity checks.
ALTER TABLE "Invoice" ADD CONSTRAINT "invoice_amounts_non_negative"
  CHECK ("subtotal" >= 0 AND "tax" >= 0 AND "total" >= 0 AND "amountPaid" >= 0);
ALTER TABLE "Invoice" ADD CONSTRAINT "invoice_not_overpaid" CHECK ("amountPaid" <= "total");
ALTER TABLE "InvoiceItem" ADD CONSTRAINT "invoice_item_positive" CHECK ("quantity" > 0 AND "unitPrice" >= 0 AND "amount" >= 0);
ALTER TABLE "Payment" ADD CONSTRAINT "payment_positive" CHECK ("amount" > 0);

-- 3) Clinical/operational sanity checks.
ALTER TABLE "Prescription" ADD CONSTRAINT "prescription_duration_range" CHECK ("durationDays" BETWEEN 1 AND 365);
ALTER TABLE "Doctor" ADD CONSTRAINT "doctor_workday_valid"
  CHECK ("workdayStartMin" >= 0 AND "workdayEndMin" <= 1440 AND "workdayEndMin" > "workdayStartMin" AND "slotMinutes" BETWEEN 5 AND 240);
ALTER TABLE "Encounter" ADD CONSTRAINT "encounter_period_valid" CHECK ("endedAt" IS NULL OR "startedAt" IS NULL OR "endedAt" >= "startedAt");
ALTER TABLE "LabOrder" ADD CONSTRAINT "lab_order_completion_valid" CHECK ("completedAt" IS NULL OR "completedAt" >= "orderedAt");

-- 4) Audit log is append-only: block UPDATE and DELETE at the database level.
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
