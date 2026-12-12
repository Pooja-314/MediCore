/**
 * Synthetic seed data for MediCore. ALL names, identifiers and values are fictional.
 * Idempotent for demo purposes: wipes operational tables and recreates a deterministic dataset.
 * Run: npm run db:seed
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient, type RoleName } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { zonedToUtc, utcToZoned } from "../src/utils/time";
import { assertDestructiveAllowed, safeDbLabel } from "../src/utils/db-safety";
import { execFileSync } from "child_process";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

// Deterministic PRNG so the dataset is reproducible.
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];
const int = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;

const PASSWORD = "Password123!";
const FIRST_F = ["Aanya", "Diya", "Isha", "Kavya", "Meera", "Nisha", "Priya", "Riya", "Sara", "Tara", "Zoya", "Anika", "Leela", "Mira"];
const FIRST_M = ["Aarav", "Arjun", "Dev", "Ishaan", "Kabir", "Karan", "Neel", "Rohan", "Samar", "Vihaan", "Yash", "Aditya", "Omar", "Ravi"];
const LAST = ["Sharma", "Verma", "Iyer", "Nair", "Reddy", "Gupta", "Mehta", "Khan", "Das", "Joshi", "Kapoor", "Bose", "Pillai", "Singh", "Rao"];
const BLOOD = ["A+", "A-", "B+", "B-", "AB+", "O+", "O-", null] as const;
const REASONS = ["Routine check-up", "Follow-up visit", "Persistent cough", "Back pain", "Headache", "Skin rash", "Blood pressure review", "Fatigue", "Knee pain", "Annual physical"];
const DX = [
  ["J06.9", "Acute upper respiratory infection, unspecified"],
  ["M54.5", "Low back pain"],
  ["R51", "Headache"],
  ["I10", "Essential (primary) hypertension"],
  ["L30.9", "Dermatitis, unspecified"],
  ["R53.83", "Other fatigue"],
  ["Z00.00", "General adult medical examination"],
] as const;

async function wipe() {
  // AuditLog is append-only via trigger; temporarily disable it for a clean demo reset.
  await prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_no_update');
  const tables = ["KnowledgeChunk", "KnowledgeDocument", "RefreshToken", "RevokedToken", "AiInteraction", "AgentWorkflow", "Notification", "AuditLog", "Payment", "InvoiceItem", "Invoice", "LabResult", "LabOrder", "Prescription", "Diagnosis", "Encounter", "WaitlistEntry", "Appointment", "Consent", "Medication", "Patient", "Staff", "Doctor", "User", "Department", "Role"];
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} CASCADE`);
  await prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_no_update');
}

async function main() {
  // SAFETY: the seed TRUNCATEs every MediCore table. Only local/disposable databases are allowed; Neon is always refused.
  assertDestructiveAllowed(process.env.DATABASE_URL, "seed (wipe and reload) the database");
  console.log(`Seeding ${safeDbLabel(process.env.DATABASE_URL)} …`);
  await wipe();
  const hash = await bcrypt.hash(PASSWORD, 10);

  const roles: [RoleName, string][] = [
    ["PATIENT", "Access own profile, appointments, results and invoices"],
    ["RECEPTIONIST", "Register patients and manage appointments"],
    ["DOCTOR", "Manage encounters for assigned patients"],
    ["NURSE", "Access permitted clinical information and record vitals"],
    ["LAB_TECHNICIAN", "Process lab orders and enter results"],
    ["BILLING_OFFICER", "Manage invoices and payments"],
    ["ADMIN", "Manage staff, departments and configuration"],
  ];
  await prisma.role.createMany({ data: roles.map(([name, description]) => ({ name, description })) });

  const deptData = [
    ["General Medicine", "GEN", "Primary care and internal medicine", "Block A, Floor 1"],
    ["Cardiology", "CARD", "Heart and vascular care", "Block B, Floor 2"],
    ["Orthopedics", "ORTH", "Bones, joints and musculoskeletal care", "Block C, Floor 1"],
    ["Pediatrics", "PED", "Child and adolescent health", "Block A, Floor 2"],
    ["Dermatology", "DERM", "Skin, hair and nail conditions", "Block D, Floor 1"],
    ["Laboratory", "LAB", "Clinical laboratory services", "Block E, Ground"],
  ] as const;
  const depts = await Promise.all(deptData.map(([name, code, description, location]) => prisma.department.create({ data: { name, code, description, location } })));
  const dept = (code: string) => depts.find((d) => d.code === code)!;

  const mkUser = (email: string, role: RoleName) => prisma.user.create({ data: { email, passwordHash: hash, roleName: role } });

  // Staff
  const staffDefs: [string, RoleName, string, string, string, string | null][] = [
    ["admin@medicore.test", "ADMIN", "Anita", "Rao", "Hospital Administrator", null],
    ["reception@medicore.test", "RECEPTIONIST", "Rahul", "Menon", "Front Desk Lead", "GEN"],
    ["nurse@medicore.test", "NURSE", "Fatima", "Sheikh", "Staff Nurse", "GEN"],
    ["lab@medicore.test", "LAB_TECHNICIAN", "Vikram", "Patel", "Senior Lab Technician", "LAB"],
    ["billing@medicore.test", "BILLING_OFFICER", "Sunita", "Kulkarni", "Billing Officer", null],
  ];
  for (const [email, role, firstName, lastName, position, code] of staffDefs) {
    const u = await mkUser(email, role);
    await prisma.staff.create({ data: { userId: u.id, firstName, lastName, position, departmentId: code ? dept(code).id : null, phone: "+91 90000 0" + int(1000, 9999) } });
  }

  // Doctors
  const docDefs: [string, string, string, string, string, number][] = [
    ["dr.sharma@medicore.test", "Rajesh", "Sharma", "GEN", "Internal Medicine", 600],
    ["dr.iyer@medicore.test", "Lakshmi", "Iyer", "CARD", "Cardiology", 1200],
    ["dr.khan@medicore.test", "Imran", "Khan", "ORTH", "Orthopedic Surgery", 1000],
    ["dr.nair@medicore.test", "Deepa", "Nair", "PED", "Pediatrics", 700],
    ["dr.bose@medicore.test", "Arnab", "Bose", "DERM", "Dermatology", 800],
    ["dr.gupta@medicore.test", "Neha", "Gupta", "GEN", "Family Medicine", 600],
  ];
  const doctors = [];
  for (const [i, [email, firstName, lastName, code, specialization, fee]] of docDefs.entries()) {
    const u = await mkUser(email, "DOCTOR");
    doctors.push(await prisma.doctor.create({ data: { userId: u.id, firstName, lastName, specialization, departmentId: dept(code).id, licenseNumber: `SYN-MC-${1000 + i}`, consultationFee: fee, phone: `+91 98000 1${String(i).padStart(4, "0")}` } }));
  }

  // Medications (synthetic formulary)
  const meds = [
    ["Paracetamol", "Acetaminophen", "Tablet", "500 mg"],
    ["Amoxicillin", "Amoxicillin", "Capsule", "500 mg"],
    ["Ibuprofen", "Ibuprofen", "Tablet", "400 mg"],
    ["Cetirizine", "Cetirizine", "Tablet", "10 mg"],
    ["Amlodipine", "Amlodipine", "Tablet", "5 mg"],
    ["Metformin", "Metformin", "Tablet", "500 mg"],
    ["Omeprazole", "Omeprazole", "Capsule", "20 mg"],
    ["Hydrocortisone Cream", "Hydrocortisone", "Cream", "1%"],
  ];
  const medications = await Promise.all(meds.map(([name, genericName, form, strength]) => prisma.medication.create({ data: { name, genericName, form, strength } })));

  // Patients (first one has a login: patient@medicore.test)
  const patients = [];
  for (let i = 0; i < 40; i++) {
    const female = rand() < 0.5;
    const firstName = pick(female ? FIRST_F : FIRST_M);
    const lastName = pick(LAST);
    const user = i === 0 ? await mkUser("patient@medicore.test", "PATIENT") : i === 1 ? await mkUser("patient2@medicore.test", "PATIENT") : null;
    const year = i % 9 === 0 ? int(2010, 2020) : int(1945, 2004);
    patients.push(
      await prisma.patient.create({
        data: {
          userId: user?.id,
          mrn: `MRN-2026${String(100000 + i).slice(-6)}`,
          firstName: i === 0 ? "Asha" : firstName,
          lastName: i === 0 ? "Verma" : lastName,
          dateOfBirth: new Date(Date.UTC(year, int(0, 11), int(1, 28))),
          gender: i === 0 ? "FEMALE" : female ? "FEMALE" : "MALE",
          phone: `+91 9${int(100000000, 999999999)}`,
          email: i === 0 ? "patient@medicore.test" : i === 1 ? "patient2@medicore.test" : `${firstName.toLowerCase()}.${lastName.toLowerCase()}${i}@example.test`,
          address: `${int(1, 200)} Synthetic Street, Sector ${int(1, 60)}, Chandigarh`,
          bloodGroup: pick(BLOOD),
          emergencyContactName: `${pick(FIRST_M)} ${lastName}`,
          emergencyContactPhone: `+91 8${int(100000000, 999999999)}`,
        },
      }),
    );
  }
  const admin = await prisma.user.findUniqueOrThrow({ where: { email: "admin@medicore.test" } });
  const reception = await prisma.user.findUniqueOrThrow({ where: { email: "reception@medicore.test" } });
  const labUser = await prisma.user.findUniqueOrThrow({ where: { email: "lab@medicore.test" } });
  const billingUser = await prisma.user.findUniqueOrThrow({ where: { email: "billing@medicore.test" } });

  // Consents: most patients consent to treatment; ~60% to data sharing. Patient #3 has none (demo of consent enforcement).
  for (const [i, p] of patients.entries()) {
    if (i === 3) continue;
    await prisma.consent.create({ data: { patientId: p.id, type: "TREATMENT", recordedById: reception.id } });
    if (i % 5 !== 2) await prisma.consent.create({ data: { patientId: p.id, type: "DATA_SHARING", recordedById: reception.id } });
    if (i % 3 === 0) await prisma.consent.create({ data: { patientId: p.id, type: "AI_PROCESSING", recordedById: reception.id } });
  }

  // Appointments: past 45 days + next 10 days, non-overlapping per doctor (slot grid).
  const now = new Date();
  let apptCount = 0;
  for (const doc of doctors) {
    for (let d = -45; d <= 10; d++) {
      const day = new Date(now.getTime() + d * 86400000);
      const dateStr = utcToZoned(day, doc.timezone).dateStr;
      const weekday = utcToZoned(zonedToUtc(dateStr, 720, doc.timezone), doc.timezone).weekday;
      if (weekday === 0) continue;
      const perDay = d === 0 ? 4 : int(1, 4);
      const used = new Set<number>();
      for (let k = 0; k < perDay; k++) {
        const slot = int(0, 15);
        if (used.has(slot)) continue;
        used.add(slot);
        const start = zonedToUtc(dateStr, doc.workdayStartMin + slot * 30, doc.timezone);
        const end = new Date(start.getTime() + 30 * 60000);
        // Patients 0 and 1 are mostly seen by Dr. Sharma (so the demo doctor has assigned patients).
        const patient = doc === doctors[0] && rand() < 0.25 ? patients[int(0, 1)] : pick(patients);
        const past = end < now;
        let status: any = "SCHEDULED";
        if (past) status = rand() < 0.72 ? "COMPLETED" : rand() < 0.6 ? "CANCELLED" : "NO_SHOW";
        else if (rand() < 0.3) status = "CONFIRMED";
        const checkedInAt = status === "COMPLETED" ? new Date(start.getTime() - int(0, 20) * 60000) : null;
        const seenAt = checkedInAt ? new Date(checkedInAt.getTime() + int(5, 45) * 60000) : null;
        try {
          const appt = await prisma.appointment.create({
            data: {
              patientId: patient.id,
              doctorId: doc.id,
              departmentId: doc.departmentId,
              startTime: start,
              endTime: end,
              status,
              reason: pick(REASONS),
              checkedInAt,
              seenAt,
              cancellationReason: status === "CANCELLED" ? "Patient requested cancellation" : null,
              createdById: reception.id,
              createdAt: new Date(start.getTime() - int(1, 10) * 86400000),
            },
          });
          apptCount++;
          // Encounters, diagnoses, prescriptions, labs and invoices for completed visits.
          if (status === "COMPLETED") {
            const [code, description] = pick(DX);
            const enc = await prisma.encounter.create({
              data: {
                patientId: patient.id,
                doctorId: doc.id,
                appointmentId: appt.id,
                status: "COMPLETED",
                type: rand() < 0.2 ? "FOLLOW_UP" : "OUTPATIENT",
                chiefComplaint: appt.reason ?? "Consultation",
                startedAt: seenAt,
                endedAt: new Date(seenAt!.getTime() + 20 * 60000),
                vitals: { temperatureC: 36 + rand() * 1.5, heartRate: int(62, 96), systolic: int(108, 145), diastolic: int(68, 92), spo2: int(95, 99) },
                diagnoses: { create: [{ code, description, recordedById: doc.userId }] },
              },
            });
            if (rand() < 0.45) {
              await prisma.prescription.create({
                data: { encounterId: enc.id, patientId: patient.id, doctorId: doc.id, medicationId: pick(medications).id, dosage: pick(["500 mg", "400 mg", "10 mg", "5 mg"]), frequency: pick(["ONCE_DAILY", "TWICE_DAILY", "THREE_TIMES_DAILY"]), durationDays: int(3, 14), status: d < -14 ? "COMPLETED" : "ACTIVE" },
              });
            }
            if (rand() < 0.35) {
              const tests = [["CBC", "Complete Blood Count"], ["BMP", "Basic Metabolic Panel"], ["LIPID", "Lipid Panel"], ["HBA1C", "Hemoglobin A1c"], ["TSH", "Thyroid Stimulating Hormone"]] as const;
              const [testCode, testName] = pick(tests);
              const orderedAt = new Date(seenAt!.getTime() + 15 * 60000);
              const done = d < -1;
              const order = await prisma.labOrder.create({
                data: {
                  patientId: patient.id,
                  encounterId: enc.id,
                  doctorId: doc.id,
                  testCode,
                  testName,
                  priority: pick(["ROUTINE", "ROUTINE", "URGENT", "STAT"] as const),
                  status: done ? "COMPLETED" : pick(["ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS"] as const),
                  orderedAt,
                  collectedAt: new Date(orderedAt.getTime() + 30 * 60000),
                  completedAt: done ? new Date(orderedAt.getTime() + int(2, 30) * 3600000) : null,
                },
              });
              if (done) {
                const results: [string, string, string, string][] =
                  testCode === "LIPID"
                    ? [
                        ["Total Cholesterol", String(int(130, 190)), "mg/dL", "<200"],
                        ["HDL Cholesterol", String(int(45, 70)), "mg/dL", "40-100"],
                        ["LDL Cholesterol", String(int(60, 99)), "mg/dL", "<100"],
                        ["Triglycerides", String(int(70, 145)), "mg/dL", "<150"],
                      ]
                    : [
                        testCode === "CBC"
                          ? ["Hemoglobin", (11 + rand() * 6).toFixed(1), "g/dL", "12-17.5"]
                          : testCode === "HBA1C"
                            ? ["HbA1c", (4.8 + rand() * 2).toFixed(1), "%", "<5.7"]
                            : testCode === "TSH"
                              ? ["TSH", (0.5 + rand() * 4).toFixed(2), "mIU/L", "0.4-4"]
                              : ["Glucose", String(int(75, 140)), "mg/dL", "70-99"],
                      ];

                for (const v of results) {
                  const num = Number(v[1]);
                  const [lo, hi] = v[3].startsWith("<")
                    ? [-Infinity, Number(v[3].slice(1))]
                    : v[3].split("-").map(Number);

                  await prisma.labResult.create({
                    data: {
                      labOrderId: order.id,
                      analyte: v[0],
                      value: v[1],
                      numericValue: num,
                      unit: v[2],
                      referenceRange: v[3],
                      flag: num < lo ? "LOW" : num > hi ? "HIGH" : "NORMAL",
                      resultedById: labUser.id,
                      resultedAt: order.completedAt!,
                    },
                  });
                }
              }
                          // Generate an invoice for the completed visit.
            const fee = Number(doc.consultationFee);
            const extra = rand() < 0.3 ? 350 : 0;
            const subtotal = fee + extra;
            const tax = Math.round(subtotal * 0.05 * 100) / 100;
            const total = subtotal + tax;

            // Simulate unpaid, partially paid, and fully paid invoices.
            const paid =
              rand() < 0.25
                ? 0
                : rand() < 0.25
                  ? Math.round(total * 0.5 * 100) / 100
                  : total;

            const invoiceStatus =
              paid === 0
                ? "ISSUED"
                : paid < total
                  ? "PARTIALLY_PAID"
                  : "PAID";

            const inv = await prisma.invoice.create({
              data: {
                invoiceNumber: `INV-SEED-${appt.id}`,
                patientId: patient.id,
                appointmentId: appt.id,
                encounterId: enc.id,
                status: invoiceStatus,
                subtotal,
                tax,
                total,
                amountPaid: paid,
                createdById: billingUser.id,
                items: {
                  create: [
                    {
                      description: "Doctor Consultation",
                      quantity: 1,
                      unitPrice: fee,
                      amount: fee,
                    },
                    ...(extra > 0
                      ? [
                          {
                            description: "Additional Hospital Service",
                            quantity: 1,
                            unitPrice: extra,
                            amount: extra,
                          },
                        ]
                      : []),
                  ],
                },
              },
            });

            if (paid > 0) {
              await prisma.payment.create({
                data: {
                  invoiceId: inv.id,
                  amount: paid,
                  method: pick(["CASH", "CARD", "UPI"] as const),
                  idempotencyKey: `seed-${inv.id}`,
                  receivedById: billingUser.id,
                  paidAt: seenAt!,
                },
              });
            }
            }
          }
        } catch {
          /* skip a rare overlap for the same patient/doctor slot */
        }
      }
    }
  }

  // A pending lab order for Dr. Sharma's demo patient, and a waitlist entry.
  await prisma.labOrder.create({ data: { patientId: patients[0].id, doctorId: doctors[0].id, testCode: "LIPID", testName: "Lipid Panel", priority: "URGENT", status: "ORDERED" } });
  await prisma.waitlistEntry.create({ data: { patientId: patients[5].id, departmentId: dept("CARD").id, preferredDate: new Date(now.getTime() + 3 * 86400000) } });
  await prisma.auditLog.create({ data: { userId: admin.id, role: "ADMIN", action: "SEED_DATA_LOADED", entityType: "System", metadata: { patients: patients.length, appointments: apptCount } } });

  // Synthetic SOP/policy documents for role-scoped retrieval (RAG). Uses the AI service embedder when reachable.
  // Runs as a child process so the seed itself keeps its minimal environment requirements.
  execFileSync("npx", ["tsx", "scripts/ingest-knowledge.ts"], {
    env: { ...process.env, JWT_SECRET: process.env.JWT_SECRET || "seed-ingestion-placeholder-not-used-for-signing" },
    stdio: "inherit",
  });
  console.log(`Seeded: ${depts.length} departments, ${doctors.length} doctors, ${patients.length} patients, ${apptCount} appointments. Password for all demo users: ${PASSWORD}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
