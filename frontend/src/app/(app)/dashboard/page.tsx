"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, CalendarClock, CalendarDays, FlaskConical, IndianRupee, Stethoscope, Users } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtDateTime, fmtMoney, fullName, titleCase } from "@/lib/format";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Spinner, StatCard } from "@/components/ui";

const STATUS_COLORS: Record<string, string> = { SCHEDULED: "#2563eb", CONFIRMED: "#14b8a6", CHECKED_IN: "#8b5cf6", COMPLETED: "#10b981", CANCELLED: "#94a3b8", NO_SHOW: "#f43f5e" };

export default function DashboardPage() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["dashboard"], queryFn: () => api<any>("/dashboard"), refetchInterval: 60_000 });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const finance = d.revenue?.length > 0;
  const appts = !["LAB_TECHNICIAN", "BILLING_OFFICER"].includes(user!.role);

  return (
    <>
      <PageHeader title={`Good ${new Date().getHours() < 12 ? "morning" : "afternoon"}, ${user!.name.split(" ")[0]}`} subtitle={`${titleCase(user!.role)} view · ${d.scope === "hospital" ? "hospital-wide" : d.scope} data`} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {user!.role !== "PATIENT" && <StatCard label="Total patients" value={d.totalPatients} icon={Users} hint={d.scope === "assigned" ? "Assigned to you" : undefined} />}
        <StatCard label="Doctors" value={d.totalDoctors} icon={Stethoscope} tone="teal" />
        {appts && <StatCard label="Today's appointments" value={d.todaysAppointments} icon={CalendarDays} tone="purple" />}
        {appts && <StatCard label="Pending appointments" value={d.pendingAppointments} icon={CalendarClock} tone="amber" />}
        {appts && <StatCard label="Completed" value={d.completedAppointments} icon={CalendarCheck} tone="green" />}
        {user!.role !== "BILLING_OFFICER" && user!.role !== "RECEPTIONIST" && <StatCard label="Pending lab orders" value={d.pendingLabOrders} icon={FlaskConical} tone="red" hint={`${d.urgentLabOrders} urgent/STAT`} />}
        {finance && <StatCard label="Outstanding balance" value={fmtMoney(d.outstandingBalance)} icon={IndianRupee} tone="amber" />}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        {finance && (
          <Card title="Revenue overview (last 6 months)" className="lg:col-span-2">
            <div className="h-72 p-4">
              <ResponsiveContainer>
                <BarChart data={d.revenue}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="month" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip formatter={(v: number) => fmtMoney(v)} />
                  <Legend />
                  <Bar dataKey="billed" name="Billed" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="collected" name="Collected" fill="#14b8a6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        )}
        {appts && (
          <Card title="Appointment statistics" className={finance ? "" : "lg:col-span-1"}>
            {d.appointmentsByStatus.length ? (
              <div className="h-72 p-2">
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={d.appointmentsByStatus} dataKey="count" nameKey="status" innerRadius={55} outerRadius={90} paddingAngle={2}>
                      {d.appointmentsByStatus.map((s: any) => (
                        <Cell key={s.status} fill={STATUS_COLORS[s.status] ?? "#64748b"} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend formatter={(v) => titleCase(String(v))} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No appointments yet" />
            )}
          </Card>
        )}
        {appts && (
          <Card title="Upcoming appointments" className="lg:col-span-2" action={<Link href="/appointments" className="text-xs font-medium text-brand-600 hover:underline">View all</Link>}>
            {d.upcomingAppointments.length ? (
              <ul className="divide-y divide-slate-100">
                {d.upcomingAppointments.map((a: any) => (
                  <li key={a.id}>
                    <Link href={`/appointments/${a.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50">
                      <div>
                        <p className="text-sm font-medium text-slate-800">{fullName(a.patient)}</p>
                        <p className="text-xs text-slate-500">
                          {a.department.name} · Dr. {a.doctor.lastName}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm text-slate-700">{fmtDateTime(a.startTime)}</p>
                        <Badge>{a.status}</Badge>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No upcoming appointments" />
            )}
          </Card>
        )}
        <Card title="Recent activity">
          {d.recentActivity.length ? (
            <ul className="divide-y divide-slate-100">
              {d.recentActivity.map((a: any) => (
                <li key={a.id} className="px-5 py-2.5">
                  <p className="text-sm text-slate-700">{titleCase(a.action)}</p>
                  <p className="text-xs text-slate-400">
                    {a.entityType} · {fmtDateTime(a.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No recent activity" />
          )}
        </Card>
      </div>
    </>
  );
}
