"use client";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Alert, Button, Field } from "@/components/ui";

export const patientSchema = z.object({
  firstName: z.string().trim().min(1, "First name is required").max(80),
  lastName: z.string().trim().min(1, "Last name is required").max(80),
  dateOfBirth: z
    .string()
    .min(1, "Date of birth is required")
    .refine((v) => new Date(v) <= new Date(), "Date of birth cannot be in the future"),
  gender: z.enum(["MALE", "FEMALE", "OTHER", "UNKNOWN"], { errorMap: () => ({ message: "Select a gender" }) }),
  phone: z.string().trim().regex(/^$|^[+\d][\d\s-]{6,19}$/, "Invalid phone number").optional(),
  email: z.string().trim().email("Invalid email").or(z.literal("")).optional(),
  address: z.string().max(300).optional(),
  bloodGroup: z.string().optional(),
  emergencyContactName: z.string().max(120).optional(),
  emergencyContactPhone: z.string().trim().regex(/^$|^[+\d][\d\s-]{6,19}$/, "Invalid phone number").optional(),
});
export type PatientFormValues = z.infer<typeof patientSchema>;

export function PatientForm({ initial, onSubmit, submitLabel = "Save patient" }: { initial?: Partial<PatientFormValues>; onSubmit: (v: PatientFormValues) => Promise<void>; submitLabel?: string }) {
  const { register, handleSubmit, formState, setError } = useForm<PatientFormValues>({
    resolver: zodResolver(patientSchema),
    defaultValues: { gender: undefined, bloodGroup: "", ...initial },
  });
  const e = formState.errors;
  const submit = async (v: PatientFormValues) => {
    try {
      await onSubmit(v);
    } catch (err: any) {
      setError("root", { message: err.message });
    }
  };
  return (
    <form onSubmit={handleSubmit(submit)} className="grid gap-4 sm:grid-cols-2" noValidate aria-label="Patient form">
      <Field label="First name *" htmlFor="firstName" error={e.firstName?.message}>
        <input id="firstName" className="input" {...register("firstName")} />
      </Field>
      <Field label="Last name *" htmlFor="lastName" error={e.lastName?.message}>
        <input id="lastName" className="input" {...register("lastName")} />
      </Field>
      <Field label="Date of birth *" htmlFor="dob" error={e.dateOfBirth?.message}>
        <input id="dob" type="date" className="input" {...register("dateOfBirth")} />
      </Field>
      <Field label="Gender *" htmlFor="gender" error={e.gender?.message}>
        <select id="gender" className="input" {...register("gender")}>
          <option value="">Select…</option>
          <option value="FEMALE">Female</option>
          <option value="MALE">Male</option>
          <option value="OTHER">Other</option>
          <option value="UNKNOWN">Unknown</option>
        </select>
      </Field>
      <Field label="Phone" htmlFor="phone" error={e.phone?.message}>
        <input id="phone" className="input" {...register("phone")} />
      </Field>
      <Field label="Email" htmlFor="pemail" error={e.email?.message}>
        <input id="pemail" type="email" className="input" {...register("email")} />
      </Field>
      <Field label="Blood group" htmlFor="bg">
        <select id="bg" className="input" {...register("bloodGroup")}>
          <option value="">Unknown</option>
          {["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
      </Field>
      <Field label="Address" htmlFor="addr">
        <input id="addr" className="input" {...register("address")} />
      </Field>
      <Field label="Emergency contact" htmlFor="ecn">
        <input id="ecn" className="input" {...register("emergencyContactName")} />
      </Field>
      <Field label="Emergency phone" htmlFor="ecp" error={e.emergencyContactPhone?.message}>
        <input id="ecp" className="input" {...register("emergencyContactPhone")} />
      </Field>
      {e.root && (
        <div className="sm:col-span-2">
          <Alert>{e.root.message}</Alert>
        </div>
      )}
      <div className="flex justify-end sm:col-span-2">
        <Button type="submit" loading={formState.isSubmitting}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
