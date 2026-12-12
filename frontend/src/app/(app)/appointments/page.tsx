"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useList } from "@/hooks/useApi";
import { fmtDateTime, fullName } from "@/lib/format";
import { Badge, Button, Card, DataTable, ErrorState, Modal, PageHeader, Pagination, Spinner } from "@/components/ui";
import { AppointmentForm } from "@/features/appointments/AppointmentForm";

const STATUSES = ["SCHEDULED", "CONFIRMED", "CHECKED_IN", "COMPLETED", "CANCELLED", "NO_SHOW"];

export default function AppointmentsPage() {
  const { can } = useAuth();
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [upcoming, setUpcoming] = useState(false);
  const [open, setOpen] = useState(false);
  const q = useList("appointments", "/appointments", { page, pageSize: 15, status, from: from || undefined, upcoming: upcoming ? "true" : undefined });

  return (
    <>
      <PageHeader
        title="Appointments"
        subtitle="Schedule, reschedule and track visits. Overlapping bookings are blocked by the server and database."
        actions={can("appointment:manage") && (<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New appointment</Button>)}
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center">
          <select aria-label="Filter by status" className="input sm:w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
          </select>
          <input aria-label="From date" type="date" className="input sm:w-48" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={upcoming} onChange={(e) => { setUpcoming(e.target.checked); setPage(1); }} /> Upcoming only
          </label>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} retry={() => q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              onRowClick={(a: any) => router.push(`/appointments/${a.id}`)}
              columns={[
                { header: "When", cell: (a: any) => fmtDateTime(a.startTime) },
                { header: "Patient", cell: (a: any) => (<div><p className="font-medium text-slate-900">{fullName(a.patient)}</p><p className="text-xs text-slate-500">{a.patient.mrn}</p></div>) },
                { header: "Doctor", cell: (a: any) => `Dr. ${fullName(a.doctor)}`, className: "hidden md:table-cell" },
                { header: "Department", cell: (a: any) => a.department.name, className: "hidden lg:table-cell" },
                { header: "Status", cell: (a: any) => <Badge>{a.status}</Badge> },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="New appointment" wide>
        <AppointmentForm onDone={(a) => { setOpen(false); router.push(`/appointments/${a.id}`); }} />
      </Modal>
    </>
  );
}
