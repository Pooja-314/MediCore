"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useList, useMutate } from "@/hooks/useApi";
import { age, fmtDate, fullName, titleCase } from "@/lib/format";
import { Badge, Button, Card, DataTable, ErrorState, Modal, PageHeader, Pagination, Spinner } from "@/components/ui";
import { PatientForm } from "@/features/patients/PatientForm";

export default function PatientsPage() {
  const { can } = useAuth();
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [gender, setGender] = useState("");
  const [bloodGroup, setBloodGroup] = useState("");
  const [open, setOpen] = useState(false);
  const q = useList("patients", "/patients", { page, pageSize: 15, search, gender, bloodGroup });
  const create = useMutate((b: any) => api("/patients", { method: "POST", body: b }), ["patients", "dashboard"]);

  return (
    <>
      <PageHeader
        title="Patients"
        subtitle="Search, filter and register synthetic patient records"
        actions={
          can("patient:create") && (
            <Button onClick={() => setOpen(true)}>
              <Plus className="h-4 w-4" /> Register patient
            </Button>
          )
        }
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input aria-label="Search patients" className="input pl-9" placeholder="Search by name, MRN or phone" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select aria-label="Filter by gender" className="input sm:w-40" value={gender} onChange={(e) => { setGender(e.target.value); setPage(1); }}>
            <option value="">All genders</option>
            <option value="FEMALE">Female</option>
            <option value="MALE">Male</option>
            <option value="OTHER">Other</option>
          </select>
          <select aria-label="Filter by blood group" className="input sm:w-40" value={bloodGroup} onChange={(e) => { setBloodGroup(e.target.value); setPage(1); }}>
            <option value="">All blood groups</option>
            {["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((b) => <option key={b}>{b}</option>)}
          </select>
        </div>
        {q.isLoading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} retry={() => q.refetch()} />
        ) : (
          <>
            <DataTable
              rows={q.data!.data}
              onRowClick={(p: any) => router.push(`/patients/${p.id}`)}
              columns={[
                { header: "Patient", cell: (p: any) => (<div><p className="font-medium text-slate-900">{fullName(p)}</p><p className="text-xs text-slate-500">{p.mrn}</p></div>) },
                { header: "Age / Gender", cell: (p: any) => `${age(p.dateOfBirth)} · ${titleCase(p.gender)}` },
                { header: "Phone", cell: (p: any) => p.phone ?? "—", className: "hidden md:table-cell" },
                { header: "Blood", cell: (p: any) => (p.bloodGroup ? <Badge color="red">{p.bloodGroup}</Badge> : "—"), className: "hidden sm:table-cell" },
                { header: "Registered", cell: (p: any) => fmtDate(p.createdAt), className: "hidden lg:table-cell" },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={open} onClose={() => setOpen(false)} title="Register patient" wide>
        <PatientForm
          submitLabel="Register patient"
          onSubmit={async (v) => {
            const p: any = await create.mutateAsync(v);
            setOpen(false);
            router.push(`/patients/${p.id}`);
          }}
        />
      </Modal>
    </>
  );
}
