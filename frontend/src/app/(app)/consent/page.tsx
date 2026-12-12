"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Plus } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useList, useMutate } from "@/hooks/useApi";
import { fmtDate, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, ErrorState, Field, Modal, PageHeader, Pagination, Spinner } from "@/components/ui";

const TYPES = ["TREATMENT", "DATA_SHARING", "AI_PROCESSING", "RESEARCH"];
const HELP: Record<string, string> = { TREATMENT: "Required for encounters, prescriptions and lab orders", DATA_SHARING: "Required for FHIR export/exchange", AI_PROCESSING: "Recorded preference; the assistant only uses aggregates", RESEARCH: "Use of de-identified data for research" };

export default function ConsentPage() {
  const { user, can } = useAuth();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const q = useList("consents", "/consents", { page, pageSize: 20 });
  const patients = useQuery({ queryKey: ["patients-picker", ""], queryFn: () => api<any>(`/patients${qs({ pageSize: 100 })}`), enabled: open && user!.role !== "PATIENT" });
  const grant = useMutate((b: any) => api("/consents", { method: "POST", body: b }), ["consents"]);
  const toggle = useMutate(({ id, status }: any) => api(`/consents/${id}`, { method: "PATCH", body: { status } }), ["consents"]);
  const form = useForm<any>({ defaultValues: { type: "TREATMENT" } });

  return (
    <>
      <PageHeader title="Consent management" subtitle="Consent is enforced by the backend before clinical actions and data exchange" actions={can("consent:manage") && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Record consent</Button>} />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {TYPES.map((t) => <div key={t} className="rounded-lg border border-slate-200 bg-white p-3"><p className="text-sm font-medium">{titleCase(t)}</p><p className="mt-1 text-xs text-slate-500">{HELP[t]}</p></div>)}
      </div>
      {toggle.isError && <div className="mb-4"><Alert>{(toggle.error as any).message}</Alert></div>}
      <Card>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              columns={[
                { header: "Patient", cell: (c: any) => (<div><p className="font-medium">{fullName(c.patient)}</p><p className="text-xs text-slate-500">{c.patient.mrn}</p></div>) },
                { header: "Type", cell: (c: any) => titleCase(c.type) },
                { header: "Status", cell: (c: any) => <Badge>{c.status}</Badge> },
                { header: "Granted", cell: (c: any) => fmtDate(c.grantedAt), className: "hidden md:table-cell" },
                { header: "Revoked", cell: (c: any) => fmtDate(c.revokedAt), className: "hidden md:table-cell" },
                ...(can("consent:manage") ? [{ header: "", cell: (c: any) => <Button variant={c.status === "GRANTED" ? "ghost" : "secondary"} className="text-xs" onClick={() => toggle.mutate({ id: c.id, status: c.status === "GRANTED" ? "REVOKED" : "GRANTED" })}>{c.status === "GRANTED" ? "Revoke" : "Re-grant"}</Button> }] : []),
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="Record consent">
        <form className="space-y-4" onSubmit={form.handleSubmit(async (v) => { try { await grant.mutateAsync({ ...v, patientId: user!.role === "PATIENT" ? user!.patientId : v.patientId, expiresAt: v.expiresAt || undefined }); setOpen(false); } catch { /* shown */ } })}>
          {user!.role !== "PATIENT" && <Field label="Patient" htmlFor="cp"><select id="cp" className="input" required {...form.register("patientId")}><option value="">Select…</option>{patients.data?.data?.map((p: any) => <option key={p.id} value={p.id}>{fullName(p)} — {p.mrn}</option>)}</select></Field>}
          <Field label="Consent type" htmlFor="ct"><select id="ct" className="input" {...form.register("type")}>{TYPES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</select></Field>
          <Field label="Expires (optional)" htmlFor="ce"><input id="ce" type="date" className="input" {...form.register("expiresAt")} /></Field>
          <Field label="Notes" htmlFor="cn"><input id="cn" className="input" {...form.register("notes")} /></Field>
          {grant.isError && <Alert>{(grant.error as any).message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={grant.isPending}>Grant consent</Button></div>
        </form>
      </Modal>
    </>
  );
}
