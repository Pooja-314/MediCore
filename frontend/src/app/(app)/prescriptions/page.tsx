"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useList, useMutate } from "@/hooks/useApi";
import { fmtDate, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, ErrorState, PageHeader, Pagination, Spinner } from "@/components/ui";

export default function PrescriptionsPage() {
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("ACTIVE");
  const q = useList("prescriptions", "/prescriptions", { page, pageSize: 15, status });
  const change = useMutate(({ id, s }: { id: string; s: string }) => api(`/prescriptions/${id}/status`, { method: "PATCH", body: { status: s } }), ["prescriptions"]);
  return (
    <>
      <PageHeader title="Prescriptions" subtitle="Created by doctors within an in-progress encounter. The AI assistant never prescribes." />
      {change.isError && <div className="mb-4"><Alert>{(change.error as any).message}</Alert></div>}
      <Card>
        <div className="border-b border-slate-100 p-4">
          <select aria-label="Status" className="input sm:w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All</option><option value="ACTIVE">Active</option><option value="COMPLETED">Completed</option><option value="CANCELLED">Cancelled</option>
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              columns={[
                { header: "Patient", cell: (p: any) => (user!.role === "PATIENT" ? fullName(p.patient) : <Link className="text-brand-600 hover:underline" href={`/patients/${p.patient.id}`}>{fullName(p.patient)}</Link>) },
                { header: "Medication", cell: (p: any) => (<div><p className="font-medium">{p.medication.name} {p.medication.strength}</p><p className="text-xs text-slate-500">{p.medication.genericName}</p></div>) },
                { header: "Regimen", cell: (p: any) => `${p.dosage} · ${titleCase(p.frequency)} · ${p.durationDays}d`, className: "hidden md:table-cell" },
                { header: "Prescriber", cell: (p: any) => `Dr. ${p.doctor.lastName}`, className: "hidden lg:table-cell" },
                { header: "Date", cell: (p: any) => fmtDate(p.createdAt), className: "hidden lg:table-cell" },
                { header: "Status", cell: (p: any) => <Badge>{p.status}</Badge> },
                ...(user!.role === "DOCTOR" ? [{ header: "", cell: (p: any) => p.status === "ACTIVE" && (<div className="flex gap-1"><Button variant="ghost" onClick={() => change.mutate({ id: p.id, s: "COMPLETED" })}>Complete</Button><Button variant="ghost" onClick={() => change.mutate({ id: p.id, s: "CANCELLED" })}>Stop</Button></div>) }] : []),
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
