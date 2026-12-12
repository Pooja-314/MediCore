"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Building2, Plus } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useMutate } from "@/hooks/useApi";
import { Alert, Button, Card, ErrorState, Field, Modal, PageHeader, Spinner, EmptyState } from "@/components/ui";

export default function DepartmentsPage() {
  const { can } = useAuth();
  const [editing, setEditing] = useState<any>(null);
  const q = useQuery({ queryKey: ["departments"], queryFn: () => api<any[]>("/departments") });
  const save = useMutate((b: any) => (b.id ? api(`/departments/${b.id}`, { method: "PUT", body: { name: b.name, code: b.code, description: b.description, location: b.location } }) : api("/departments", { method: "POST", body: b })), ["departments"]);
  const form = useForm<any>();
  const open = (d: any) => { setEditing(d); form.reset(d); };

  return (
    <>
      <PageHeader title="Departments" subtitle="Clinical and operational units" actions={can("department:manage") && <Button onClick={() => open({ name: "", code: "", description: "", location: "" })}><Plus className="h-4 w-4" /> Add department</Button>} />
      {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : !q.data!.length ? <EmptyState /> : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {q.data!.map((d) => (
            <Card key={d.id} className="p-5">
              <div className="flex items-start justify-between">
                <span className="rounded-lg bg-teal-50 p-2 text-teal-600"><Building2 className="h-5 w-5" /></span>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">{d.code}</span>
              </div>
              <h3 className="mt-3 font-semibold text-slate-900">{d.name}</h3>
              <p className="mt-1 line-clamp-2 text-sm text-slate-500">{d.description ?? "—"}</p>
              <p className="mt-1 text-xs text-slate-400">{d.location}</p>
              <div className="mt-4 flex gap-4 text-xs text-slate-600">
                <span><b>{d._count.doctors}</b> doctors</span>
                <span><b>{d._count.staff}</b> staff</span>
                <span><b>{d._count.appointments}</b> appointments</span>
              </div>
              {can("department:manage") && <Button variant="ghost" className="mt-3 px-0" onClick={() => open(d)}>Edit</Button>}
            </Card>
          ))}
        </div>
      )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? "Edit department" : "Add department"}>
        <form className="space-y-4" onSubmit={form.handleSubmit(async (v) => { try { await save.mutateAsync({ ...v, id: editing?.id }); setEditing(null); } catch { /* shown */ } })}>
          <Field label="Name" htmlFor="dn"><input id="dn" className="input" required {...form.register("name")} /></Field>
          <Field label="Code (2–8 letters)" htmlFor="dc"><input id="dc" className="input" required {...form.register("code")} /></Field>
          <Field label="Description" htmlFor="dd"><input id="dd" className="input" {...form.register("description")} /></Field>
          <Field label="Location" htmlFor="dl"><input id="dl" className="input" {...form.register("location")} /></Field>
          {save.isError && <Alert>{(save.error as any).message}</Alert>}
          <div className="flex justify-end"><Button type="submit" loading={save.isPending}>Save</Button></div>
        </form>
      </Modal>
    </>
  );
}
