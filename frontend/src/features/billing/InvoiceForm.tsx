"use client";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { api, qs } from "@/lib/api";
import { fmtMoney, fullName } from "@/lib/format";
import { Alert, Button, Field } from "@/components/ui";

export const invoiceSchema = z.object({
  patientId: z.string().uuid("Select a patient"),
  taxRate: z.coerce.number<number>().min(0).max(30),
  items: z
    .array(z.object({ description: z.string().trim().min(2, "Description required"), quantity: z.coerce.number<number>().int().min(1, "Min 1"), unitPrice: z.coerce.number<number>().min(0, "Must be ≥ 0") }))
    .min(1, "Add at least one line item"),
});
type Values = z.input<typeof invoiceSchema>;

export function InvoiceForm({ onSubmit }: { onSubmit: (v: any) => Promise<void> }) {
  const patients = useQuery({ queryKey: ["patients-picker", ""], queryFn: () => api<any>(`/patients${qs({ pageSize: 100 })}`) });
  const { register, control, handleSubmit, watch, formState, setError } = useForm<Values, unknown, z.output<typeof invoiceSchema>>({
    resolver: zodResolver(invoiceSchema),
    defaultValues: { patientId: "", taxRate: 0, items: [{ description: "Consultation fee", quantity: 1, unitPrice: 500 }] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  const items = watch("items");
  const subtotal = items.reduce((s, i) => s + (Number(i.quantity) || 0) * (Number(i.unitPrice) || 0), 0);
  const tax = (subtotal * (Number(watch("taxRate")) || 0)) / 100;
  const e = formState.errors;
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={handleSubmit(async (v) => {
        try {
          await onSubmit({ patientId: v.patientId, taxRate: v.taxRate / 100, items: v.items });
        } catch (err: any) {
          setError("root", { message: err.message });
        }
      })}
    >
      <Field label="Patient *" htmlFor="ip" error={e.patientId?.message}>
        <select id="ip" className="input" {...register("patientId")}>
          <option value="">Select…</option>
          {patients.data?.data?.map((p: any) => <option key={p.id} value={p.id}>{fullName(p)} — {p.mrn}</option>)}
        </select>
      </Field>
      <div className="space-y-2">
        <p className="label">Line items</p>
        {fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-12 gap-2">
            <input aria-label={`Item ${i + 1} description`} className="input col-span-6" {...register(`items.${i}.description`)} />
            <input aria-label={`Item ${i + 1} quantity`} type="number" className="input col-span-2" {...register(`items.${i}.quantity`)} />
            <input aria-label={`Item ${i + 1} unit price`} type="number" step="0.01" className="input col-span-3" {...register(`items.${i}.unitPrice`)} />
            <button type="button" className="col-span-1 text-slate-400 hover:text-rose-600" aria-label="Remove item" onClick={() => remove(i)}><Trash2 className="mx-auto h-4 w-4" /></button>
            {e.items?.[i] && <p className="col-span-12 text-xs text-rose-600">{e.items[i]?.description?.message ?? e.items[i]?.quantity?.message ?? e.items[i]?.unitPrice?.message}</p>}
          </div>
        ))}
        {e.items?.root?.message && <p className="text-xs text-rose-600">{e.items.root.message}</p>}
        <Button type="button" variant="ghost" onClick={() => append({ description: "", quantity: 1, unitPrice: 0 })}><Plus className="h-4 w-4" /> Add item</Button>
      </div>
      <Field label="Tax rate (%)" htmlFor="tax"><input id="tax" type="number" className="input w-32" {...register("taxRate")} /></Field>
      <div className="rounded-lg bg-slate-50 p-3 text-sm">
        <div className="flex justify-between"><span>Subtotal</span><span>{fmtMoney(subtotal)}</span></div>
        <div className="flex justify-between"><span>Tax</span><span>{fmtMoney(tax)}</span></div>
        <div className="flex justify-between font-semibold"><span>Total</span><span>{fmtMoney(subtotal + tax)}</span></div>
      </div>
      {e.root && <Alert>{e.root.message}</Alert>}
      <div className="flex justify-end"><Button type="submit" loading={formState.isSubmitting}>Generate invoice</Button></div>
    </form>
  );
}
