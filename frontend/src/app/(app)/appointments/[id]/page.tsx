"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, CalendarClock, CheckCircle2, ClipboardPlus, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useItem, useMutate } from "@/hooks/useApi";
import { fmtDateTime, fullName } from "@/lib/format";
import { Alert, Badge, Button, Card, DetailRow, ErrorState, Field, Modal, PageHeader, Spinner } from "@/components/ui";
import { AppointmentForm } from "@/features/appointments/AppointmentForm";

export default function AppointmentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user, can } = useAuth();
  const router = useRouter();
  const q = useItem<any>("appointment", `/appointments/${id}`);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [resched, setResched] = useState(false);
  const inv = ["appointment", "appointments", "dashboard"];
  const cancel = useMutate((r: string) => api(`/appointments/${id}/cancel`, { method: "PATCH", body: { reason: r } }), inv);
  const setStatus = useMutate((s: string) => api(`/appointments/${id}/status`, { method: "PATCH", body: { status: s } }), inv);
  const startEnc = useMutate((b: any) => api("/encounters", { method: "POST", body: b }), ["encounters", "appointment"]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const a = q.data;
  const active = ["SCHEDULED", "CONFIRMED"].includes(a.status);
  const err = (cancel.error ?? setStatus.error ?? startEnc.error) as any;

  return (
    <>
      <Link href="/appointments" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Appointments</Link>
      <PageHeader
        title={`Appointment · ${fullName(a.patient)}`}
        subtitle={`${fmtDateTime(a.startTime)} – ${new Date(a.endTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${a.department.name}`}
        actions={
          <>
            {active && can("appointment:checkin") && <Button variant="teal" loading={setStatus.isPending} onClick={() => setStatus.mutate("CHECKED_IN")}><CheckCircle2 className="h-4 w-4" /> Check in</Button>}
            {a.status === "SCHEDULED" && can("appointment:checkin") && <Button variant="secondary" onClick={() => setStatus.mutate("CONFIRMED")}>Confirm</Button>}
            {user!.role === "DOCTOR" && ["CHECKED_IN", "CONFIRMED", "SCHEDULED"].includes(a.status) && !a.encounter && (
              <Button loading={startEnc.isPending} onClick={async () => { const e: any = await startEnc.mutateAsync({ patientId: a.patient.id, appointmentId: a.id, chiefComplaint: a.reason || "Consultation" }); router.push(`/encounters/${e.id}`); }}>
                <ClipboardPlus className="h-4 w-4" /> Start encounter
              </Button>
            )}
            {active && can("appointment:manage") && <Button variant="secondary" onClick={() => setResched(true)}><CalendarClock className="h-4 w-4" /> Reschedule</Button>}
            {active && can("appointment:manage") && <Button variant="danger" onClick={() => setCancelOpen(true)}><XCircle className="h-4 w-4" /> Cancel</Button>}
          </>
        }
      />
      {err && <div className="mb-4"><Alert>{err.message}</Alert></div>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Details">
          <dl className="divide-y divide-slate-100 px-5 py-2">
            <DetailRow label="Status" value={<Badge>{a.status}</Badge>} />
            <DetailRow label="Patient" value={<Link className="text-brand-600 hover:underline" href={`/patients/${a.patient.id}`}>{fullName(a.patient)} ({a.patient.mrn})</Link>} />
            <DetailRow label="Doctor" value={`Dr. ${fullName(a.doctor)} · ${a.doctor.specialization}`} />
            <DetailRow label="Doctor time zone" value={a.doctor.timezone} />
            <DetailRow label="Reason" value={a.reason} />
            <DetailRow label="Checked in" value={fmtDateTime(a.checkedInAt)} />
            {a.cancellationReason && <DetailRow label="Cancellation reason" value={a.cancellationReason} />}
            {a.encounter && <DetailRow label="Encounter" value={<Link className="text-brand-600 hover:underline" href={`/encounters/${a.encounter.id}`}>{a.encounter.status}</Link>} />}
          </dl>
        </Card>
        <Card title="Timeline">
          <ol className="space-y-3 px-5 py-4 text-sm">
            <li>Created · {fmtDateTime(a.createdAt)}</li>
            {a.checkedInAt && <li>Checked in · {fmtDateTime(a.checkedInAt)}</li>}
            {a.seenAt && <li>Seen by doctor · {fmtDateTime(a.seenAt)}</li>}
            <li>Last updated · {fmtDateTime(a.updatedAt)}</li>
          </ol>
        </Card>
      </div>
      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel appointment">
        <div className="space-y-4">
          <Field label="Reason (required)" htmlFor="creason"><input id="creason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep</Button>
            <Button variant="danger" disabled={reason.trim().length < 3} loading={cancel.isPending} onClick={async () => { await cancel.mutateAsync(reason); setCancelOpen(false); }}>Cancel appointment</Button>
          </div>
        </div>
      </Modal>
      <Modal open={resched} onClose={() => setResched(false)} title="Reschedule appointment" wide>
        <AppointmentForm reschedule={{ ...a, departmentId: a.department.id, doctorId: a.doctor.id, patientId: a.patient.id }} onDone={() => setResched(false)} />
      </Modal>
    </>
  );
}
