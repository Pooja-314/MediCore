"use client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ShieldCheck, UserPlus } from "lucide-react";
import { useForm } from "react-hook-form";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useMutate } from "@/hooks/useApi";
import { fmtDateTime, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, DetailRow, Field, Modal, PageHeader, Spinner } from "@/components/ui";

export default function SettingsPage() {
  const { user, can } = useAuth();
  const ai = useQuery({ queryKey: ["ai-status"], queryFn: () => api<any>("/ai/status") });
  const check = useQuery({ queryKey: ["ai-check"], queryFn: () => api<any>("/ai/status?check=true"), enabled: false, retry: false });
  const staff = useQuery({ queryKey: ["staff"], queryFn: () => api<any[]>("/staff"), enabled: can("staff:read") });
  const notif = useQuery({ queryKey: ["notifications"], queryFn: () => api<any>("/notifications"), enabled: can("notification:read") });
  const depts = useQuery({ queryKey: ["departments"], queryFn: () => api<any[]>("/departments"), enabled: can("staff:manage") });
  const toggle = useMutate(({ id, isActive }: any) => api(`/staff/${id}/status`, { method: "PATCH", body: { isActive } }), ["staff"]);
  const create = useMutate((b: any) => api("/staff", { method: "POST", body: b }), ["staff"]);
  const retry = useMutate(() => api("/notifications/retry-failed", { method: "POST" }), ["notifications"]);
  const [open, setOpen] = useState(false);
  const form = useForm<any>({ defaultValues: { role: "RECEPTIONIST" } });

  return (
    <>
      <PageHeader title="Settings" subtitle="Your account, system status and administration" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="My account">
          <dl className="divide-y divide-slate-100 px-5 py-2">
            <DetailRow label="Name" value={user!.name} />
            <DetailRow label="Email" value={user!.email} />
            <DetailRow label="Role" value={<Badge color="blue">{user!.role}</Badge>} />
          </dl>
          <div className="border-t border-slate-100 px-5 py-3">
            <p className="label flex items-center gap-1"><ShieldCheck className="h-3.5 w-3.5" /> Effective permissions (enforced server-side)</p>
            <div className="mt-2 flex flex-wrap gap-1">{user!.permissions.map((p) => <span key={p} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">{p}</span>)}</div>
          </div>
        </Card>
        <Card title="AI assistant status">
          {ai.isLoading ? <Spinner /> : (
            <dl className="divide-y divide-slate-100 px-5 py-2">
              <DetailRow label="Feature enabled" value={ai.data?.enabled ? <Badge color="green">Enabled</Badge> : <Badge>Disabled</Badge>} />
              <DetailRow label="AI service" value={<Badge color={ai.data?.service === "up" ? "green" : "red"}>{ai.data?.service ?? "unknown"}</Badge>} />
              <DetailRow label="Answer mode" value={<Badge color={ai.data?.mode === "live" ? "green" : "amber"}>{({ live: "Live LLM (configured)", mock: "Mock (no LLM configured)", template: "Template fallback", disabled: "Disabled" } as Record<string, string>)[ai.data?.mode] ?? "unknown"}</Badge>} />
              <DetailRow label="Configured provider" value={ai.data?.llm?.requested_provider ?? "—"} />
              <DetailRow label="Active provider / model" value={ai.data?.llm ? `${ai.data.llm.active_provider} / ${ai.data.llm.model ?? "—"}` : "—"} />
              {ai.data?.llm?.problem && <DetailRow label="Configuration issue" value={<span className="text-amber-700">{ai.data.llm.problem}</span>} />}
              <DetailRow label="Prompt version" value={<span className="font-mono text-xs">{ai.data?.promptVersion}</span>} />
            </dl>
          )}
          {user!.role === "ADMIN" && (
            <div className="border-t border-slate-100 px-5 py-3">
              <Button variant="secondary" loading={check.isFetching} onClick={() => check.refetch()}>Run live LLM check</Button>
              {check.data?.check && (
                <p className={`mt-2 text-sm ${check.data.check.ok ? "text-emerald-700" : "text-rose-700"}`}>
                  {check.data.check.ok ? `Live provider responded (${check.data.check.provider} / ${check.data.check.model}, ${check.data.check.latency_ms} ms).` : `Live check failed: ${String(check.data.check.error_kind ?? "unknown").replace(/_/g, " ")}.`}
                </p>
              )}
            </div>
          )}
        </Card>
        {can("notification:read") && (
          <Card title="Notification outbox (sandbox)" action={can("staff:manage") && <Button variant="ghost" loading={retry.isPending} onClick={() => retry.mutate(undefined)}>Retry failed</Button>}>
            <div className="flex gap-3 px-5 py-3 text-sm">{Object.entries(notif.data?.meta?.counts ?? {}).map(([k, v]) => <span key={k}><Badge>{k}</Badge> {String(v)}</span>)}</div>
            <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto">{notif.data?.data?.slice(0, 15).map((n: any) => <li key={n.id} className="flex justify-between px-5 py-2 text-xs"><span>{n.channel} · {n.subject}</span><Badge>{n.status}</Badge></li>)}</ul>
          </Card>
        )}
        {can("staff:read") && (
          <Card title="Staff accounts" className="lg:col-span-2" action={<Button variant="ghost" onClick={() => setOpen(true)}><UserPlus className="h-4 w-4" /> Add staff</Button>}>
            {staff.isLoading ? <Spinner /> : (
              <DataTable
                rows={staff.data ?? []}
                columns={[
                  { header: "Name", cell: (u: any) => { const p = u.staff ?? u.doctor; return p ? `${p.firstName} ${p.lastName}` : "—"; } },
                  { header: "Email", cell: (u: any) => u.email },
                  { header: "Role", cell: (u: any) => titleCase(u.roleName) },
                  { header: "Last login", cell: (u: any) => fmtDateTime(u.lastLoginAt), className: "hidden md:table-cell" },
                  { header: "Status", cell: (u: any) => <Badge color={u.isActive ? "green" : "gray"}>{u.isActive ? "Active" : "Inactive"}</Badge> },
                  { header: "", cell: (u: any) => u.id !== user!.id && <Button variant="ghost" className="text-xs" onClick={() => toggle.mutate({ id: u.id, isActive: !u.isActive })}>{u.isActive ? "Deactivate" : "Activate"}</Button> },
                ]}
              />
            )}
          </Card>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Add staff account">
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit(async (v) => { try { await create.mutateAsync({ ...v, departmentId: v.departmentId || undefined }); setOpen(false); form.reset({ role: "RECEPTIONIST" }); } catch { /* shown */ } })}>
          {[["firstName", "First name"], ["lastName", "Last name"], ["email", "Email"], ["password", "Temporary password"], ["position", "Position"]].map(([k, l]) => <Field key={k} label={l} htmlFor={`s${k}`}><input id={`s${k}`} type={k === "password" ? "password" : "text"} className="input" required {...form.register(k)} /></Field>)}
          <Field label="Role" htmlFor="srole"><select id="srole" className="input" {...form.register("role")}>{["RECEPTIONIST", "NURSE", "LAB_TECHNICIAN", "BILLING_OFFICER", "ADMIN"].map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}</select></Field>
          <Field label="Department" htmlFor="sdept"><select id="sdept" className="input" {...form.register("departmentId")}><option value="">None</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          {create.isError && <div className="sm:col-span-2"><Alert>{(create.error as any).message}</Alert></div>}
          <div className="flex justify-end sm:col-span-2"><Button type="submit" loading={create.isPending}>Create account</Button></div>
        </form>
      </Modal>
    </>
  );
}
