"use client";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CheckCircle2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { api, newKey, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtDateTime, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Field, cx } from "@/components/ui";

export function BookingAssistant() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState(user?.role === "PATIENT" ? user.patientId ?? "" : "");
  const [departmentId, setDepartmentId] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [preferredDate, setDate] = useState(new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [wf, setWf] = useState<any>(null);
  const [chosen, setChosen] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useMemo(() => newKey(), [wf === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const depts = useQuery({ queryKey: ["departments"], queryFn: () => api<any[]>("/departments") });
  const doctors = useQuery({ queryKey: ["doctors", departmentId], queryFn: () => api<any>(`/doctors${qs({ departmentId, pageSize: 50 })}`), enabled: !!departmentId });
  const patients = useQuery({ queryKey: ["patients-picker", ""], queryFn: () => api<any>(`/patients${qs({ pageSize: 100 })}`), enabled: user?.role !== "PATIENT" });

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setWf(await api("/agent/appointment-workflows", { method: "POST", body: { patientId, departmentId: departmentId || undefined, doctorId: doctorId || undefined, preferredDate, reason }, headers: { "Idempotency-Key": key } }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/agent/appointment-workflows/${wf.id}/confirm`, { method: "POST", body: { approve: true, slotStart: chosen.start, doctorId: chosen.doctorId } });
      setWf(r);
      setChosen(null);
      ["appointments", "dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    try {
      setWf(await api(`/agent/appointment-workflows/${wf.id}/cancel`, { method: "POST" }));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="space-y-4 p-5">
      <Alert kind="info">
        <span className="flex items-start gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" /> The assistant checks availability and conflicts and proposes slots. <b>Nothing is booked until you approve.</b></span>
      </Alert>
      {!wf || ["CANCELLED", "FAILED"].includes(wf.state) ? (
        <div className="space-y-3">
          {user?.role !== "PATIENT" && (
            <Field label="Patient" htmlFor="bp"><select id="bp" className="input" value={patientId} onChange={(e) => setPatientId(e.target.value)}><option value="">Select…</option>{patients.data?.data?.map((p: any) => <option key={p.id} value={p.id}>{fullName(p)} — {p.mrn}</option>)}</select></Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department" htmlFor="bd"><select id="bd" className="input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setDoctorId(""); }}><option value="">Select…</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
            <Field label="Doctor (optional)" htmlFor="bdoc"><select id="bdoc" className="input" value={doctorId} disabled={!departmentId} onChange={(e) => setDoctorId(e.target.value)}><option value="">Any available</option>{doctors.data?.data?.map((d: any) => <option key={d.id} value={d.id}>Dr. {fullName(d)}</option>)}</select></Field>
            <Field label="Preferred date" htmlFor="bdate"><input id="bdate" type="date" className="input" value={preferredDate} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Reason" htmlFor="breason"><input id="breason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </div>
          {wf?.state === "FAILED" && <Alert>Workflow failed: {wf.error}</Alert>}
          <Button onClick={() => { setWf(null); start(); }} loading={busy} disabled={!patientId || !departmentId || reason.trim().length < 3}>Find available slots</Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between"><span className="text-sm text-slate-600">Workflow state</span><Badge>{wf.state}</Badge></div>
          {wf.error && wf.state !== "COMPLETED" && <Alert kind="warning">{wf.error}</Alert>}
          {wf.state === "AWAITING_CONFIRMATION" && (
            <>
              <p className="text-sm font-medium">Proposed slots</p>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Proposed slots">
                {(wf.proposedSlots ?? []).map((s: any) => (
                  <button key={s.doctorId + s.start} role="radio" aria-checked={chosen?.start === s.start && chosen?.doctorId === s.doctorId} onClick={() => setChosen(s)} className={cx("rounded-lg border p-3 text-left text-sm", chosen?.start === s.start && chosen?.doctorId === s.doctorId ? "border-brand-600 bg-brand-50" : "border-slate-200 hover:border-brand-300")}>
                    <p className="font-medium">{fmtDateTime(s.start)}</p>
                    <p className="text-xs text-slate-500">{s.doctorName} · {s.department}</p>
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <Button variant="teal" disabled={!chosen} loading={busy} onClick={confirm}><CheckCircle2 className="h-4 w-4" /> Approve & book</Button>
                <Button variant="secondary" onClick={cancel}>Cancel</Button>
              </div>
            </>
          )}
          {wf.state === "ESCALATED" && <Alert kind="warning">No suitable slot could be booked automatically. Please contact reception or add the patient to the waiting list.</Alert>}
          {wf.state === "COMPLETED" && (
            <Alert kind="success">
              <span className="flex items-center gap-2"><CalendarCheck className="h-4 w-4" /> Appointment booked for {fmtDateTime(wf.selectedSlot?.start)}. <Link className="font-medium underline" href={`/appointments/${wf.appointmentId}`}>View appointment</Link></span>
            </Alert>
          )}
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">State history ({(wf.history ?? []).length} steps)</summary>
            <ol className="mt-2 space-y-1">{(wf.history ?? []).map((h: any, i: number) => <li key={i}>{new Date(h.at).toLocaleTimeString()} — {h.from ? `${titleCase(h.from)} → ` : ""}{titleCase(h.to)} {h.note && `(${h.note})`}</li>)}</ol>
          </details>
          {["COMPLETED", "ESCALATED", "CANCELLED"].includes(wf.state) && <Button variant="ghost" onClick={() => setWf(null)}>Start a new request</Button>}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
