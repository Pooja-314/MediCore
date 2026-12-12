"use client";
import { useState } from "react";
import { useList } from "@/hooks/useApi";
import { fmtDateTime, titleCase } from "@/lib/format";
import { Badge, Card, DataTable, ErrorState, PageHeader, Pagination, Spinner } from "@/components/ui";

export default function AuditLogsPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [outcome, setOutcome] = useState("");
  const [entityType, setEntityType] = useState("");
  const q = useList("audit", "/audit-logs", { page, pageSize: 25, action, outcome, entityType });
  return (
    <>
      <PageHeader title="Audit logs" subtitle="Append-only trail of sensitive access, denials and changes" />
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row">
          <input aria-label="Action" className="input" placeholder="Filter action (e.g. PATIENT_VIEWED)" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} />
          <select aria-label="Entity" className="input sm:w-48" value={entityType} onChange={(e) => { setEntityType(e.target.value); setPage(1); }}>
            <option value="">All entities</option>
            {["Patient", "Appointment", "Encounter", "Prescription", "LabOrder", "Invoice", "Payment", "Consent", "User", "FHIR", "AiInteraction", "AgentWorkflow", "route"].map((e) => <option key={e}>{e}</option>)}
          </select>
          <select aria-label="Outcome" className="input sm:w-40" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}>
            <option value="">All outcomes</option><option>SUCCESS</option><option>DENIED</option><option>FAILURE</option>
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              columns={[
                { header: "Time", cell: (a: any) => fmtDateTime(a.createdAt) },
                { header: "Actor", cell: (a: any) => (<div><p className="text-sm">{a.user?.email ?? "anonymous"}</p><p className="text-xs text-slate-500">{titleCase(a.role ?? "")}</p></div>) },
                { header: "Action", cell: (a: any) => <span className="font-mono text-xs">{a.action}</span> },
                { header: "Entity", cell: (a: any) => (<div className="text-xs"><p>{a.entityType}</p><p className="truncate text-slate-400" title={a.entityId}>{a.entityId?.slice(0, 18)}</p></div>), className: "hidden md:table-cell" },
                { header: "Request", cell: (a: any) => <span className="font-mono text-xs text-slate-400">{a.requestId?.slice(0, 8)}</span>, className: "hidden lg:table-cell" },
                { header: "Outcome", cell: (a: any) => <Badge>{a.outcome}</Badge> },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}
