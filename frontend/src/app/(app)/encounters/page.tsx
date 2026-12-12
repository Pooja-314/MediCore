"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useList } from "@/hooks/useApi";
import { fmtDateTime, fullName, titleCase } from "@/lib/format";
import { Badge, Card, DataTable, ErrorState, PageHeader, Pagination, Spinner } from "@/components/ui";

export default function EncountersPage() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const q = useList("encounters", "/encounters", { page, pageSize: 15, status });
  return (
    <>
      <PageHeader title="Encounters" subtitle="Clinical visits. Doctors start encounters from an appointment." />
      <Card>
        <div className="border-b border-slate-100 p-4">
          <select aria-label="Status" className="input sm:w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              onRowClick={(e: any) => router.push(`/encounters/${e.id}`)}
              columns={[
                { header: "Started", cell: (e: any) => fmtDateTime(e.startedAt ?? e.createdAt) },
                { header: "Patient", cell: (e: any) => (<div><p className="font-medium">{fullName(e.patient)}</p><p className="text-xs text-slate-500">{e.patient.mrn}</p></div>) },
                { header: "Complaint", cell: (e: any) => e.chiefComplaint, className: "hidden md:table-cell" },
                { header: "Doctor", cell: (e: any) => `Dr. ${e.doctor.lastName}`, className: "hidden lg:table-cell" },
                { header: "Type", cell: (e: any) => titleCase(e.type), className: "hidden lg:table-cell" },
                { header: "Status", cell: (e: any) => <Badge>{e.status}</Badge> },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
