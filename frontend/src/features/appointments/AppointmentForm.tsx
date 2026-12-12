"use client";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, newKey, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtTime, fullName } from "@/lib/format";
import { Alert, Button, Field, cx } from "@/components/ui";

export const appointmentSchema = z.object({
  patientId: z.string().uuid("Select a patient"),
  departmentId: z.string().uuid("Select a department"),
  doctorId: z.string().uuid("Select a doctor"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Select a date"),
  slot: z.string().min(1, "Select an available time slot"),
  reason: z.string().max(500).optional(),
});
type Values = z.infer<typeof appointmentSchema>;

const today = () => new Date().toISOString().slice(0, 10);

export function AppointmentForm({ fixedPatient, reschedule, onDone }: { fixedPatient?: { id: string; label: string }; reschedule?: any; onDone: (a: any) => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const idemKey = useMemo(() => newKey(), []); // one key per form instance → safe retries
  const [patientSearch, setPatientSearch] = useState("");
  const patientFixed = fixedPatient ?? (user?.role === "PATIENT" && user.patientId ? { id: user.patientId, label: user.name } : undefined);
  const { register, handleSubmit, watch, setValue, setError, formState } = useForm<Values>({
    resolver: zodResolver(appointmentSchema),
    defaultValues: {
      patientId: reschedule?.patientId ?? patientFixed?.id ?? "",
      departmentId: reschedule?.departmentId ?? "",
      doctorId: reschedule?.doctorId ?? "",
      date: today(),
      slot: "",
      reason: reschedule?.reason ?? "",
    },
  });
  const [departmentId, doctorId, date, slot] = watch(["departmentId", "doctorId", "date", "slot"]);

  const depts = useQuery({ queryKey: ["departments"], queryFn: () => api<any[]>("/departments") });
  const doctors = useQuery({ queryKey: ["doctors", departmentId], queryFn: () => api<any>(`/doctors${qs({ departmentId, pageSize: 100 })}`), enabled: !!departmentId });
  const patients = useQuery({
    queryKey: ["patients-picker", patientSearch],
    queryFn: () => api<any>(`/patients${qs({ search: patientSearch, pageSize: 20 })}`),
    enabled: !patientFixed && !reschedule,
  });
  const slots = useQuery({
    queryKey: ["availability", doctorId, date],
    queryFn: () => api<any>(`/doctors/${doctorId}/availability${qs({ date })}`),
    enabled: !!doctorId && /^\d{4}-\d{2}-\d{2}$/.test(date),
  });

  const submit = async (v: Values) => {
    try {
      const a = reschedule
        ? await api(`/appointments/${reschedule.id}`, { method: "PUT", body: { startTime: v.slot } })
        : await api("/appointments", { method: "POST", body: { patientId: v.patientId, doctorId: v.doctorId, departmentId: v.departmentId, startTime: v.slot, reason: v.reason || undefined }, headers: { "Idempotency-Key": idemKey } });
      ["appointments", "appointment", "dashboard", "patient", "availability"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      onDone(a);
    } catch (e: any) {
      if (e.status === 409) qc.invalidateQueries({ queryKey: ["availability"] });
      setError("root", { message: e.message });
    }
  };
  const e = formState.errors;

  return (
    <form onSubmit={handleSubmit(submit)} className="space-y-4" noValidate aria-label="Appointment form">
      {!reschedule && (
        <Field label="Patient *" htmlFor="patient" error={e.patientId?.message}>
          {patientFixed ? (
            <input className="input" value={patientFixed.label} disabled />
          ) : (
            <div className="space-y-2">
              <input aria-label="Search patient" className="input" placeholder="Search patient by name or MRN…" value={patientSearch} onChange={(ev) => setPatientSearch(ev.target.value)} />
              <select id="patient" className="input" {...register("patientId")}>
                <option value="">Select patient…</option>
                {patients.data?.data?.map((p: any) => (
                  <option key={p.id} value={p.id}>
                    {fullName(p)} — {p.mrn}
                  </option>
                ))}
              </select>
            </div>
          )}
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Department *" htmlFor="dept" error={e.departmentId?.message}>
          <select id="dept" className="input" disabled={!!reschedule} {...register("departmentId", { onChange: () => { setValue("doctorId", ""); setValue("slot", ""); } })}>
            <option value="">Select…</option>
            {depts.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Doctor *" htmlFor="doctor" error={e.doctorId?.message}>
          <select id="doctor" className="input" disabled={!departmentId || !!reschedule} {...register("doctorId", { onChange: () => setValue("slot", "") })}>
            <option value="">Select…</option>
            {doctors.data?.data?.map((d: any) => (
              <option key={d.id} value={d.id}>
                Dr. {fullName(d)} · {d.specialization}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Date *" htmlFor="date" error={e.date?.message}>
          <input id="date" type="date" min={today()} className="input" {...register("date", { onChange: () => setValue("slot", "") })} />
        </Field>
      </div>
      <Field label="Available time *" error={e.slot?.message}>
        {!doctorId ? (
          <p className="text-sm text-slate-500">Select a doctor to see availability.</p>
        ) : slots.isLoading ? (
          <p className="text-sm text-slate-500">Checking availability…</p>
        ) : slots.error ? (
          <Alert>{(slots.error as any).message}</Alert>
        ) : slots.data?.slots.length ? (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6" role="radiogroup" aria-label="Available slots">
            {slots.data.slots.map((s: any) => (
              <button
                type="button"
                role="radio"
                aria-checked={slot === s.start}
                key={s.start}
                onClick={() => setValue("slot", s.start, { shouldValidate: true })}
                className={cx("rounded-md border px-2 py-1.5 text-xs font-medium", slot === s.start ? "border-brand-600 bg-brand-600 text-white" : "border-slate-200 text-slate-700 hover:border-brand-300 hover:bg-brand-50")}
              >
                {fmtTime(s.start)}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-amber-700">No free slots on this day (doctor time zone: {slots.data?.timezone}). Try another date.</p>
        )}
      </Field>
      {!reschedule && (
        <Field label="Reason for visit" htmlFor="reason">
          <input id="reason" className="input" {...register("reason")} />
        </Field>
      )}
      {e.root && <Alert>{e.root.message}</Alert>}
      <div className="flex justify-end">
        <Button type="submit" loading={formState.isSubmitting}>
          {reschedule ? "Reschedule" : "Book appointment"}
        </Button>
      </div>
    </form>
  );
}
