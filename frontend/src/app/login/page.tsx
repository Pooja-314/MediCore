"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Activity, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Alert, Button, Field } from "@/components/ui";

const schema = z.object({ email: z.string().email("Enter a valid email"), password: z.string().min(1, "Password is required") });
type Form = z.infer<typeof schema>;

const DEMO = [
  ["Administrator", "admin@medicore.test"],
  ["Receptionist", "reception@medicore.test"],
  ["Doctor", "dr.sharma@medicore.test"],
  ["Nurse", "nurse@medicore.test"],
  ["Lab Technician", "lab@medicore.test"],
  ["Billing Officer", "billing@medicore.test"],
  ["Patient", "patient@medicore.test"],
];

function LoginInner() {
  const { login, user } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, setValue, formState } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });

  useEffect(() => {
    if (user) router.replace("/dashboard");
  }, [user, router]);

  const onSubmit = async (v: Form) => {
    setError(null);
    try {
      await login(v.email, v.password);
      router.replace("/dashboard");
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-gradient-to-br from-brand-700 via-brand-600 to-teal-600 p-12 text-white lg:flex">
        <div className="flex items-center gap-2 text-lg font-bold">
          <Activity className="h-6 w-6" /> MediCore
        </div>
        <div>
          <h1 className="text-4xl font-semibold leading-tight">Hospital operations,
            <br /> organised and secure.</h1>
          <p className="mt-4 max-w-md text-brand-100">Appointments, encounters, laboratory, billing and consent — with role-based access and a full audit trail.</p>
        </div>
        <p className="flex items-center gap-2 text-xs text-brand-100">
          <ShieldCheck className="h-4 w-4" /> Synthetic data only · No regulatory compliance claimed
        </p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold text-slate-900">Sign in</h2>
          <p className="mt-1 text-sm text-slate-500">Use your MediCore staff or patient account.</p>
          {params.get("expired") && (
            <div className="mt-4">
              <Alert kind="warning">Your session expired. Please sign in again.</Alert>
            </div>
          )}
          <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
            <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
              <input id="email" type="email" autoComplete="username" className="input" {...register("email")} />
            </Field>
            <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
              <input id="password" type="password" autoComplete="current-password" className="input" {...register("password")} />
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" className="w-full" loading={formState.isSubmitting}>
              Sign in
            </Button>
          </form>
          <div className="mt-8 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Demo accounts · password Password123!</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {DEMO.map(([role, email]) => (
                <button
                  key={email}
                  type="button"
                  onClick={() => {
                    setValue("email", email);
                    setValue("password", "Password123!");
                  }}
                  className="rounded-md border border-slate-200 px-2 py-1.5 text-left text-xs text-slate-600 hover:border-brand-300 hover:bg-brand-50"
                >
                  {role}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginInner />
    </Suspense>
  );
}
