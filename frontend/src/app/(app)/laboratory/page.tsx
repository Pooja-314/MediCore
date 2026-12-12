"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { FlaskConical, Plus } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useList, useMutate } from "@/hooks/useApi";
import { fmtDateTime, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, ErrorState, Field, Modal, PageHeader, Pagination, Spinner, cx } from "@/components/ui";

const FILTERS = ["", "ORDERED", "SAMPLE_COLLECTED", "IN_PROGRESS", "COMPLETED", "CANCELLED"];
const NEXT: Record<string, [string, string][]> = { ORDERED: [["SAMPLE_COLLECTED", "Collect sample"]], SAMPLE_COLLECTED: [["IN_PROGRESS", "Start processing"]] };

export default function LaboratoryPage() {
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [resultFor, setResultFor] = useState<any>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [rows, setRows] = useState<{ analyte: string; value: string; unit: string }[]>([]);
  const q = useList("lab-orders", "/lab-orders", { page, pageSize: 15, status, priority });
  const catalog = useQuery({ queryKey: ["lab-catalog"], queryFn: () => api<any[]>("/lab-orders/catalog") });
  const patients = useQuery({ queryKey: ["patients-picker", ""], queryFn: () => api<any>(`/patients${qs({ pageSize: 100 })}`), enabled: orderOpen });
  const inv = ["lab-orders", "dashboard"];
  const transition = useMutate(({ id, s }: { id: string; s: string }) => api(`/lab-orders/${id}/status`, { method: "PATCH", body: { status: s } }), inv);
  const results = useMutate((b: any) => api("/lab-results", { method: "POST", body: b }), inv);
  const order = useMutate((b: any) => api("/lab-orders", { method: "POST", body: b }), inv);
  const form = useForm<any>({ defaultValues: { priority: "ROUTINE" } });
  const isLab = user!.role === "LAB_TECHNICIAN";

  const openResults = (o: any) => {
    const t = catalog.data?.find((c) => c.code === o.testCode);
    setRows((t?.analytes ?? [{ name: "", unit: "" }]).map((a: any) => ({ analyte: a.name, value: "", unit: a.unit, range: a.referenceRange })));
    setResultFor(o);
  };

  return (
    <>
      <PageHeader title="Laboratory" subtitle="Orders, sample tracking and synthetic results" actions={user!.role === "DOCTOR" && <Button onClick={() => setOrderOpen(true)}><Plus className="h-4 w-4" /> New lab order</Button>} />
      {transition.isError && <div className="mb-4"><Alert>{(transition.error as any).message}</Alert></div>}
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1" role="tablist">
            {FILTERS.map((f) => (
              <button key={f || "all"} role="tab" aria-selected={status === f} onClick={() => { setStatus(f); setPage(1); }} className={cx("rounded-full px-3 py-1 text-xs font-medium", status === f ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
                {f ? titleCase(f) : "All"}
              </button>
            ))}
          </div>
          <select aria-label="Priority" className="input sm:w-40" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">Any priority</option><option>ROUTINE</option><option>URGENT</option><option>STAT</option>
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              columns={[
                { header: "Ordered", cell: (o: any) => fmtDateTime(o.orderedAt) },
                { header: "Patient", cell: (o: any) => (<div><p className="font-medium">{fullName(o.patient)}</p><p className="text-xs text-slate-500">{o.patient.mrn}</p></div>) },
                { header: "Test", cell: (o: any) => (<div><p>{o.testName}</p><p className="text-xs text-slate-500">Dr. {o.doctor.lastName}</p></div>) },
                { header: "Priority", cell: (o: any) => <Badge>{o.priority}</Badge>, className: "hidden sm:table-cell" },
                { header: "Results", className: "hidden lg:table-cell", cell: (o: any) => o.results.length ? (<ul className="space-y-0.5 text-xs">{o.results.map((r: any) => <li key={r.id}>{r.analyte}: <b>{r.value}</b> {r.unit} <span className="text-slate-400">({r.referenceRange})</span> {r.flag !== "NORMAL" && <Badge>{r.flag}</Badge>}</li>)}</ul>) : "—" },
                { header: "Status", cell: (o: any) => <Badge>{o.status}</Badge> },
                {
                  header: "Actions",
                  cell: (o: any) => (
                    <div className="flex flex-wrap gap-1">
                      {isLab && NEXT[o.status]?.map(([s, l]) => <Button key={s} variant="secondary" className="px-2 py-1 text-xs" onClick={() => transition.mutate({ id: o.id, s })}>{l}</Button>)}
                      {isLab && ["SAMPLE_COLLECTED", "IN_PROGRESS"].includes(o.status) && <Button variant="teal" className="px-2 py-1 text-xs" onClick={() => openResults(o)}>Enter results</Button>}
                      {["ORDERED", "SAMPLE_COLLECTED"].includes(o.status) && (isLab || user!.role === "DOCTOR") && <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => confirm("Cancel this order?") && transition.mutate({ id: o.id, s: "CANCELLED" })}>Cancel</Button>}
                    </div>
                  ),
                },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>

      <Modal open={!!resultFor} onClose={() => setResultFor(null)} title={`Enter results · ${resultFor?.testName ?? ""}`} wide>
        {resultFor && (
          <div className="space-y-4">
            <Alert kind="info">Patient: {fullName(resultFor.patient)} ({resultFor.patient.mrn}). The server verifies the result is attached to this patient&apos;s order and validates units.</Alert>
            {rows.map((r: any, i) => (
              <div key={i} className="grid grid-cols-3 gap-3">
                <Field label="Analyte" htmlFor={`an${i}`}><input id={`an${i}`} className="input" value={r.analyte} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, analyte: e.target.value } : x)))} /></Field>
                <Field label={`Value ${r.range ? `(ref ${r.range})` : ""}`} htmlFor={`v${i}`}><input id={`v${i}`} className="input" value={r.value} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} /></Field>
                <Field label="Unit" htmlFor={`u${i}`}><input id={`u${i}`} className="input" value={r.unit} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} /></Field>
              </div>
            ))}
            {results.isError && <Alert>{(results.error as any).message}</Alert>}
            <div className="flex justify-end">
              <Button
                variant="teal"
                loading={results.isPending}
                disabled={rows.some((r) => !r.analyte || !r.value)}
                onClick={async () => {
                  try {
                    await results.mutateAsync({ labOrderId: resultFor.id, patientId: resultFor.patient.id, complete: true, results: rows.map(({ analyte, value, unit }) => ({ analyte, value, unit })) });
                    setResultFor(null);
                  } catch { /* shown */ }
                }}
              >
                <FlaskConical className="h-4 w-4" /> Save & complete
              </Button>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={orderOpen} onClose={() => setOrderOpen(false)} title="New lab order">
        <form className="space-y-4" onSubmit={form.handleSubmit(async (v) => { try { await order.mutateAsync(v); setOrderOpen(false); form.reset({ priority: "ROUTINE" }); } catch { /* shown */ } })}>
          <Field label="Patient (assigned to you)" htmlFor="lp"><select id="lp" className="input" required {...form.register("patientId")}><option value="">Select…</option>{patients.data?.data?.map((p: any) => <option key={p.id} value={p.id}>{fullName(p)} — {p.mrn}</option>)}</select></Field>
          <Field label="Test" htmlFor="lt"><select id="lt" className="input" required {...form.register("testCode")}><option value="">Select…</option>{catalog.data?.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></Field>
          <Field label="Priority" htmlFor="lpr"><select id="lpr" className="input" {...form.register("priority")}><option>ROUTINE</option><option>URGENT</option><option>STAT</option></select></Field>
          {order.isError && <Alert>{(order.error as any).message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={order.isPending}>Place order</Button></div>
        </form>
      </Modal>
    </>
  );
}
