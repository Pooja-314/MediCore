"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Plus, Search } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useList, useMutate } from "@/hooks/useApi";
import { fmtMoney, fullName, fmtTime } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, ErrorState, Field, Modal, PageHeader, Pagination, Spinner } from "@/components/ui";

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export default function DoctorsPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [departmentId, setDept] = useState("");
  const [open, setOpen] = useState(false);
  const [avail, setAvail] = useState<any>(null);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const depts = useQuery({ queryKey: ["departments"], queryFn: () => api<any[]>("/departments") });
  const q = useList("doctors", "/doctors", { page, pageSize: 15, search, departmentId });
  const slots = useQuery({ queryKey: ["availability", avail?.id, date], queryFn: () => api<any>(`/doctors/${avail.id}/availability${qs({ date })}`), enabled: !!avail });
  const create = useMutate((b: any) => api("/doctors", { method: "POST", body: b }), ["doctors"]);
  const form = useForm<any>({ defaultValues: { consultationFee: 500, timezone: "Asia/Kolkata", workdayStart: "09:00", workdayEnd: "17:00", slotMinutes: 30 } });

  return (
    <>
      <PageHeader title="Doctors" subtitle="Clinicians, specialisations and availability" actions={can("doctor:manage") && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Add doctor</Button>} />
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input aria-label="Search doctors" className="input pl-9" placeholder="Search by name or specialisation" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select aria-label="Department" className="input sm:w-56" value={departmentId} onChange={(e) => { setDept(e.target.value); setPage(1); }}>
            <option value="">All departments</option>
            {depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              onRowClick={setAvail}
              columns={[
                { header: "Doctor", cell: (d: any) => (<div><p className="font-medium text-slate-900">Dr. {fullName(d)}</p><p className="text-xs text-slate-500">{d.licenseNumber}</p></div>) },
                { header: "Specialisation", cell: (d: any) => d.specialization },
                { header: "Department", cell: (d: any) => <Badge color="teal">{d.department.name}</Badge>, className: "hidden md:table-cell" },
                { header: "Hours", cell: (d: any) => `${hhmm(d.workdayStartMin)}–${hhmm(d.workdayEndMin)} (${d.timezone})`, className: "hidden lg:table-cell" },
                { header: "Fee", cell: (d: any) => fmtMoney(d.consultationFee), className: "hidden sm:table-cell" },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={!!avail} onClose={() => setAvail(null)} title={avail ? `Availability · Dr. ${fullName(avail)}` : ""}>
        <Field label="Date" htmlFor="adate"><input id="adate" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div className="mt-4">
          {slots.isLoading ? <Spinner /> : slots.data?.slots.length ? (
            <div className="grid grid-cols-4 gap-2">{slots.data.slots.map((s: any) => <span key={s.start} className="rounded-md bg-teal-50 px-2 py-1 text-center text-xs text-teal-700">{fmtTime(s.start)}</span>)}</div>
          ) : <p className="text-sm text-slate-500">No free slots on this date.</p>}
        </div>
      </Modal>
      <Modal open={open} onClose={() => setOpen(false)} title="Add doctor" wide>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={form.handleSubmit(async (v) => {
            const [sh, sm] = v.workdayStart.split(":").map(Number);
            const [eh, em] = v.workdayEnd.split(":").map(Number);
            try {
              await create.mutateAsync({ email: v.email, password: v.password, firstName: v.firstName, lastName: v.lastName, departmentId: v.departmentId, specialization: v.specialization, licenseNumber: v.licenseNumber, consultationFee: Number(v.consultationFee), timezone: v.timezone, workdayStartMin: sh * 60 + sm, workdayEndMin: eh * 60 + em, slotMinutes: Number(v.slotMinutes) });
              setOpen(false);
              form.reset();
            } catch { /* shown below */ }
          })}
        >
          {[["firstName", "First name"], ["lastName", "Last name"], ["email", "Login email"], ["password", "Temporary password"], ["specialization", "Specialisation"], ["licenseNumber", "License number"]].map(([k, l]) => (
            <Field key={k} label={l} htmlFor={k}><input id={k} type={k === "password" ? "password" : "text"} className="input" required {...form.register(k)} /></Field>
          ))}
          <Field label="Department" htmlFor="ddept"><select id="ddept" className="input" required {...form.register("departmentId")}><option value="">Select…</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          <Field label="Time zone (IANA)" htmlFor="tz"><input id="tz" className="input" {...form.register("timezone")} /></Field>
          <Field label="Workday start" htmlFor="ws"><input id="ws" type="time" className="input" {...form.register("workdayStart")} /></Field>
          <Field label="Workday end" htmlFor="we"><input id="we" type="time" className="input" {...form.register("workdayEnd")} /></Field>
          <Field label="Slot minutes" htmlFor="sl"><input id="sl" type="number" className="input" {...form.register("slotMinutes")} /></Field>
          <Field label="Consultation fee (₹)" htmlFor="fee"><input id="fee" type="number" className="input" {...form.register("consultationFee")} /></Field>
          {create.isError && <div className="sm:col-span-2"><Alert>{(create.error as any).message}</Alert></div>}
          <div className="flex justify-end sm:col-span-2"><Button type="submit" loading={create.isPending}>Create doctor</Button></div>
        </form>
      </Modal>
    </>
  );
}
