"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, CalendarPlus, Pencil, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useItem, useMutate } from "@/hooks/useApi";
import { age, fmtDate, fmtDateTime, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, DetailRow, EmptyState, ErrorState, Modal, PageHeader, Spinner, cx } from "@/components/ui";
import { PatientForm } from "@/features/patients/PatientForm";
import { AppointmentForm } from "@/features/appointments/AppointmentForm";

const TABS = ["Appointments", "Encounters", "Laboratory", "Consents"] as const;

export default function PatientDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user, can } = useAuth();
  const router = useRouter();
  const q = useItem<any>("patient", `/patients/${id}`);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Appointments");
  const [edit, setEdit] = useState(false);
  const [book, setBook] = useState(false);
  const update = useMutate((b: any) => api(`/patients/${id}`, { method: "PUT", body: b }), ["patient", "patients"]);
  const archive = useMutate(() => api(`/patients/${id}`, { method: "DELETE" }), ["patients"]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  const visibleTabs = TABS.filter((t) => (t === "Encounters" ? p.access.clinical : t === "Laboratory" ? p.access.clinical || user!.role === "LAB_TECHNICIAN" : t === "Consents" ? p.consents.length || can("consent:read") : can("appointment:read")));
  const canEdit = can("patient:update") && (user!.role !== "PATIENT" || user!.patientId === p.id);

  return (
    <>
      <Link href="/patients" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" /> Patients
      </Link>
      <PageHeader
        title={fullName(p)}
        subtitle={`${p.mrn} · ${age(p.dateOfBirth)} years · ${titleCase(p.gender)}`}
        actions={
          <>
            {can("appointment:manage") && user!.role !== "PATIENT" && (
              <Button variant="teal" onClick={() => setBook(true)}>
                <CalendarPlus className="h-4 w-4" /> Book appointment
              </Button>
            )}
            {canEdit && (
              <Button variant="secondary" onClick={() => setEdit(true)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
            {can("patient:delete") && (
              <Button
                variant="danger"
                loading={archive.isPending}
                onClick={async () => {
                  if (confirm("Archive this patient? Future appointments will be cancelled; history is retained.")) {
                    await archive.mutateAsync(undefined);
                    router.push("/patients");
                  }
                }}
              >
                <Trash2 className="h-4 w-4" /> Archive
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Demographics">
          <dl className="divide-y divide-slate-100 px-5 py-2">
            <DetailRow label="Date of birth" value={fmtDate(p.dateOfBirth)} />
            <DetailRow label="Phone" value={p.phone} />
            <DetailRow label="Email" value={p.email} />
            <DetailRow label="Address" value={p.address} />
            <DetailRow label="Blood group" value={p.bloodGroup} />
            <DetailRow label="Emergency contact" value={p.emergencyContactName ? `${p.emergencyContactName} (${p.emergencyContactPhone ?? "—"})` : null} />
          </dl>
          {!p.access.clinical && <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">Clinical records are hidden for your role.</p>}
        </Card>
        <Card className="lg:col-span-2">
          <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-slate-100 px-3 pt-2">
            {visibleTabs.map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx("whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium", tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500 hover:text-slate-800")}>
                {t}
              </button>
            ))}
          </div>
          {tab === "Appointments" && (
            <DataTable
              rows={p.appointments}
              onRowClick={(a: any) => router.push(`/appointments/${a.id}`)}
              empty={<EmptyState title="No appointments" />}
              columns={[
                { header: "Date", cell: (a: any) => fmtDateTime(a.startTime) },
                { header: "Doctor", cell: (a: any) => `Dr. ${fullName(a.doctor)}` },
                { header: "Department", cell: (a: any) => a.department.name, className: "hidden md:table-cell" },
                { header: "Status", cell: (a: any) => <Badge>{a.status}</Badge> },
              ]}
            />
          )}
          {tab === "Encounters" && (
            <DataTable
              rows={p.encounters}
              onRowClick={(e: any) => router.push(`/encounters/${e.id}`)}
              empty={<EmptyState title="No encounters" />}
              columns={[
                { header: "Date", cell: (e: any) => fmtDate(e.createdAt) },
                { header: "Complaint", cell: (e: any) => e.chiefComplaint },
                { header: "Diagnoses", cell: (e: any) => e.diagnoses.map((d: any) => d.code).join(", ") || "—", className: "hidden md:table-cell" },
                { header: "Status", cell: (e: any) => <Badge>{e.status}</Badge> },
              ]}
            />
          )}
          {tab === "Laboratory" && (
            <DataTable
              rows={p.labOrders}
              empty={<EmptyState title="No lab orders" />}
              columns={[
                { header: "Ordered", cell: (l: any) => fmtDate(l.orderedAt) },
                { header: "Test", cell: (l: any) => l.testName },
                { header: "Results", cell: (l: any) => (l.results?.length ? l.results.map((r: any) => `${r.analyte}: ${r.value} ${r.unit ?? ""}`).join("; ") : "—"), className: "hidden md:table-cell" },
                { header: "Status", cell: (l: any) => <Badge>{l.status}</Badge> },
              ]}
            />
          )}
          {tab === "Consents" && (
            <DataTable
              rows={p.consents}
              empty={<EmptyState title="No consents recorded" action={<Link href="/consent" className="text-sm text-brand-600">Manage consent</Link>} />}
              columns={[
                { header: "Type", cell: (c: any) => titleCase(c.type) },
                { header: "Status", cell: (c: any) => <Badge>{c.status}</Badge> },
                { header: "Updated", cell: (c: any) => fmtDate(c.updatedAt) },
              ]}
            />
          )}
        </Card>
      </div>
      <Modal open={edit} onClose={() => setEdit(false)} title="Edit patient" wide>
        <PatientForm
          initial={{ ...p, dateOfBirth: p.dateOfBirth?.slice(0, 10), phone: p.phone ?? "", email: p.email ?? "", bloodGroup: p.bloodGroup ?? "", address: p.address ?? "", emergencyContactName: p.emergencyContactName ?? "", emergencyContactPhone: p.emergencyContactPhone ?? "" }}
          onSubmit={async (v) => {
            await update.mutateAsync(v);
            setEdit(false);
          }}
        />
      </Modal>
      <Modal open={book} onClose={() => setBook(false)} title="Book appointment" wide>
        <AppointmentForm
          fixedPatient={{ id: p.id, label: `${fullName(p)} (${p.mrn})` }}
          onDone={(a) => {
            setBook(false);
            router.push(`/appointments/${a.id}`);
          }}
        />
      </Modal>
      {update.isError && <Alert>{(update.error as any).message}</Alert>}
    </>
  );
}
