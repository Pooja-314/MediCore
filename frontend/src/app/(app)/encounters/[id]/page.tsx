"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { ArrowLeft, CheckCircle2, FlaskConical, HeartPulse, Pill, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useItem, useMutate } from "@/hooks/useApi";
import { age, fmtDateTime, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, PageHeader, Spinner } from "@/components/ui";

const VITALS: [string, string][] = [["temperatureC", "Temp (°C)"], ["heartRate", "Heart rate"], ["systolic", "Systolic"], ["diastolic", "Diastolic"], ["respiratoryRate", "Resp. rate"], ["spo2", "SpO₂ (%)"], ["weightKg", "Weight (kg)"]];

export default function EncounterDetail() {
  const { id } = useParams<{ id: string }>();
  const { user, can } = useAuth();
  const q = useItem<any>("encounter", `/encounters/${id}`);
  const [modal, setModal] = useState<null | "dx" | "rx" | "lab" | "vitals">(null);
  const meds = useQuery({ queryKey: ["medications"], queryFn: () => api<any[]>("/medications"), enabled: modal === "rx" });
  const catalog = useQuery({ queryKey: ["lab-catalog"], queryFn: () => api<any[]>("/lab-orders/catalog"), enabled: modal === "lab" });
  const inv = ["encounter", "encounters", "prescriptions", "lab-orders"];
  const status = useMutate((s: string) => api(`/encounters/${id}/status`, { method: "PATCH", body: { status: s } }), inv);
  const addDx = useMutate((b: any) => api(`/encounters/${id}/diagnoses`, { method: "POST", body: b }), inv);
  const addRx = useMutate((b: any) => api("/prescriptions", { method: "POST", body: { ...b, encounterId: id, durationDays: Number(b.durationDays) } }), inv);
  const addLab = useMutate((b: any) => api("/lab-orders", { method: "POST", body: { ...b, encounterId: id, patientId: q.data.patient.id } }), inv);
  const vitals = useMutate((b: any) => api(`/encounters/${id}/vitals`, { method: "PATCH", body: Object.fromEntries(Object.entries(b).filter(([, v]) => v !== "" && v != null).map(([k, v]) => [k, Number(v)])) }), inv);
  const form = useForm<any>();

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const e = q.data;
  const open = e.status === "IN_PROGRESS" || e.status === "PLANNED";
  const isDoc = user!.role === "DOCTOR";
  const err = (status.error ?? addDx.error ?? addRx.error ?? addLab.error ?? vitals.error) as any;
  const submit = (m: any) => form.handleSubmit(async (v) => { try { await m.mutateAsync(v); setModal(null); form.reset(); } catch { /* shown */ } });
  const mErr = { dx: addDx, rx: addRx, lab: addLab, vitals }[modal ?? "dx"]?.error as any;

  return (
    <>
      <Link href="/encounters" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Encounters</Link>
      <PageHeader
        title={`Encounter · ${fullName(e.patient)}`}
        subtitle={`${e.patient.mrn} · ${age(e.patient.dateOfBirth)} y · ${titleCase(e.type)} · Dr. ${fullName(e.doctor)}`}
        actions={
          <>
            {open && can("encounter:vitals") && <Button variant="secondary" onClick={() => { form.reset(e.vitals ?? {}); setModal("vitals"); }}><HeartPulse className="h-4 w-4" /> Vitals</Button>}
            {open && isDoc && <Button variant="teal" loading={status.isPending} onClick={() => status.mutate("COMPLETED")}><CheckCircle2 className="h-4 w-4" /> Complete</Button>}
            {open && isDoc && <Button variant="ghost" onClick={() => confirm("Cancel this encounter?") && status.mutate("CANCELLED")}>Cancel</Button>}
          </>
        }
      />
      <div className="mb-4 flex items-center gap-2"><Badge>{e.status}</Badge><span className="text-sm text-slate-500">Started {fmtDateTime(e.startedAt)}{e.endedAt && ` · ended ${fmtDateTime(e.endedAt)}`}</span></div>
      {err && <div className="mb-4"><Alert>{err.message}</Alert></div>}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Chief complaint & vitals">
          <p className="px-5 pt-4 text-sm text-slate-700">{e.chiefComplaint}</p>
          {e.notes && <p className="px-5 pt-2 text-sm text-slate-500">{e.notes}</p>}
          <dl className="grid grid-cols-2 gap-3 p-5">
            {VITALS.map(([k, l]) => (
              <div key={k} className="rounded-lg bg-slate-50 p-2"><dt className="text-xs text-slate-500">{l}</dt><dd className="text-sm font-semibold">{e.vitals?.[k] ?? "—"}</dd></div>
            ))}
          </dl>
        </Card>
        <div className="space-y-6 lg:col-span-2">
          <Card title="Diagnoses (clinician-entered)" action={open && isDoc && <Button variant="ghost" onClick={() => { form.reset({ type: "PRIMARY" }); setModal("dx"); }}><Plus className="h-4 w-4" /> Add</Button>}>
            <DataTable rows={e.diagnoses} empty={<EmptyState title="No diagnoses recorded" text="At least one diagnosis is required to complete the encounter." />} columns={[{ header: "Code", cell: (d: any) => <span className="font-mono">{d.code}</span> }, { header: "Description", cell: (d: any) => d.description }, { header: "Type", cell: (d: any) => <Badge color="purple">{d.type}</Badge> }]} />
          </Card>
          <Card title="Prescriptions" action={open && isDoc && <Button variant="ghost" onClick={() => { form.reset({ frequency: "TWICE_DAILY", durationDays: 5 }); setModal("rx"); }}><Pill className="h-4 w-4" /> Prescribe</Button>}>
            <DataTable rows={e.prescriptions} empty={<EmptyState title="No prescriptions" />} columns={[{ header: "Medication", cell: (p: any) => `${p.medication.name} ${p.medication.strength}` }, { header: "Dosage", cell: (p: any) => `${p.dosage} · ${titleCase(p.frequency)}` }, { header: "Days", cell: (p: any) => p.durationDays }, { header: "Status", cell: (p: any) => <Badge>{p.status}</Badge> }]} />
          </Card>
          <Card title="Laboratory orders" action={open && isDoc && <Button variant="ghost" onClick={() => { form.reset({ priority: "ROUTINE" }); setModal("lab"); }}><FlaskConical className="h-4 w-4" /> Order test</Button>}>
            <DataTable rows={e.labOrders} empty={<EmptyState title="No lab orders" />} columns={[{ header: "Test", cell: (l: any) => l.testName }, { header: "Priority", cell: (l: any) => <Badge>{l.priority}</Badge> }, { header: "Results", cell: (l: any) => l.results.map((r: any) => `${r.analyte} ${r.value}${r.unit ? " " + r.unit : ""} (${r.flag})`).join("; ") || "—" }, { header: "Status", cell: (l: any) => <Badge>{l.status}</Badge> }]} />
          </Card>
        </div>
      </div>

      <Modal open={modal === "dx"} onClose={() => setModal(null)} title="Record diagnosis">
        <form className="space-y-4" onSubmit={submit(addDx)}>
          <Field label="ICD-10 code (e.g. J06.9)" htmlFor="code"><input id="code" className="input" required {...form.register("code")} /></Field>
          <Field label="Description" htmlFor="desc"><input id="desc" className="input" required {...form.register("description")} /></Field>
          <Field label="Type" htmlFor="dtype"><select id="dtype" className="input" {...form.register("type")}><option>PRIMARY</option><option>SECONDARY</option></select></Field>
          {mErr && <Alert>{mErr.message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={addDx.isPending}>Save diagnosis</Button></div>
        </form>
      </Modal>
      <Modal open={modal === "rx"} onClose={() => setModal(null)} title="New prescription">
        <form className="space-y-4" onSubmit={submit(addRx)}>
          <Field label="Medication" htmlFor="med"><select id="med" className="input" required {...form.register("medicationId")}><option value="">Select…</option>{meds.data?.map((m) => <option key={m.id} value={m.id}>{m.name} {m.strength} ({m.form})</option>)}</select></Field>
          <Field label="Dosage (e.g. 500 mg)" htmlFor="dose"><input id="dose" className="input" required {...form.register("dosage")} /></Field>
          <Field label="Frequency" htmlFor="freq"><select id="freq" className="input" {...form.register("frequency")}>{["ONCE_DAILY", "TWICE_DAILY", "THREE_TIMES_DAILY", "FOUR_TIMES_DAILY", "EVERY_8_HOURS", "AS_NEEDED", "AT_BEDTIME"].map((f) => <option key={f} value={f}>{titleCase(f)}</option>)}</select></Field>
          <Field label="Duration (days)" htmlFor="dur"><input id="dur" type="number" min={1} max={365} className="input" {...form.register("durationDays")} /></Field>
          <Field label="Instructions" htmlFor="ins"><input id="ins" className="input" {...form.register("instructions")} /></Field>
          {mErr && <Alert>{mErr.message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={addRx.isPending}>Prescribe</Button></div>
        </form>
      </Modal>
      <Modal open={modal === "lab"} onClose={() => setModal(null)} title="Order laboratory test">
        <form className="space-y-4" onSubmit={submit(addLab)}>
          <Field label="Test" htmlFor="test"><select id="test" className="input" required {...form.register("testCode")}><option value="">Select…</option>{catalog.data?.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></Field>
          <Field label="Priority" htmlFor="prio"><select id="prio" className="input" {...form.register("priority")}><option>ROUTINE</option><option>URGENT</option><option>STAT</option></select></Field>
          <Field label="Notes" htmlFor="lnotes"><input id="lnotes" className="input" {...form.register("notes")} /></Field>
          {mErr && <Alert>{mErr.message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={addLab.isPending}>Place order</Button></div>
        </form>
      </Modal>
      <Modal open={modal === "vitals"} onClose={() => setModal(null)} title="Record vitals">
        <form className="grid grid-cols-2 gap-4" onSubmit={submit(vitals)}>
          {VITALS.map(([k, l]) => <Field key={k} label={l} htmlFor={k}><input id={k} type="number" step="any" className="input" {...form.register(k)} /></Field>)}
          {mErr && <div className="col-span-2"><Alert>{mErr.message}</Alert></div>}
          <div className="col-span-2 flex justify-end"><Button type="submit" loading={vitals.isPending}>Save vitals</Button></div>
        </form>
      </Modal>
    </>
  );
}
