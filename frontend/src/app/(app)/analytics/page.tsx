"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, CalendarCheck, Clock, FlaskConical, Gauge, XCircle } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import { Alert, Card, EmptyState, ErrorState, PageHeader, Spinner, StatCard } from "@/components/ui";

const get = (r: string, days: number) => api<any>(`/analytics/${r}?days=${days}`);

export default function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const overview = useQuery({ queryKey: ["an-overview", days], queryFn: () => get("overview", days) });
  const appts = useQuery({ queryKey: ["an-appts", days], queryFn: () => get("appointments", days) });
  const waits = useQuery({ queryKey: ["an-waits", days], queryFn: () => get("wait-times", days) });
  const labs = useQuery({ queryKey: ["an-labs", days], queryFn: () => get("lab-turnaround", days) });
  const pop = useQuery({ queryKey: ["an-pop"], queryFn: () => get("population", days) });

  return (
    <>
      <PageHeader
        title="Analytics"
        subtitle="Operational metrics computed by the FastAPI analytics service. No diagnoses or treatment recommendations."
        actions={
          <select aria-label="Period" className="input w-40" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          </select>
        }
      />
      {overview.isLoading ? <Spinner /> : overview.error ? (
        <ErrorState error={overview.error} retry={() => overview.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
            <StatCard label="Appointments" value={overview.data.appointments.total_appointments} icon={Activity} />
            <StatCard label="Utilization" value={`${overview.data.utilization_rate}%`} icon={Gauge} tone="teal" />
            <StatCard label="Completion" value={`${overview.data.appointments.completion_rate}%`} icon={CalendarCheck} tone="green" />
            <StatCard label="Cancellation" value={`${overview.data.appointments.cancellation_rate}%`} icon={XCircle} tone="red" />
            <StatCard label="Avg wait" value={overview.data.average_wait_minutes != null ? `${overview.data.average_wait_minutes} min` : "—"} icon={Clock} tone="amber" />
            <StatCard label="Lab TAT" value={overview.data.average_lab_turnaround_hours != null ? `${overview.data.average_lab_turnaround_hours} h` : "—"} icon={FlaskConical} tone="purple" hint={`${overview.data.open_lab_backlog} open`} />
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <Card title="Appointments per day">
              {appts.data?.by_day?.length ? (
                <div className="h-72 p-4"><ResponsiveContainer><LineChart data={appts.data.by_day}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="day" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip /><Legend /><Line dataKey="total" name="Total" stroke="#2563eb" strokeWidth={2} dot={false} /><Line dataKey="completed" name="Completed" stroke="#14b8a6" strokeWidth={2} dot={false} /><Line dataKey="cancelled" name="Cancelled" stroke="#f43f5e" strokeWidth={2} dot={false} /></LineChart></ResponsiveContainer></div>
              ) : <EmptyState title="No appointment data in this period" />}
            </Card>
            <Card title="By department">
              {appts.data?.by_department?.length ? (
                <div className="h-72 p-4"><ResponsiveContainer><BarChart data={appts.data.by_department}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="department" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip /><Legend /><Bar dataKey="completed" name="Completed" stackId="a" fill="#14b8a6" /><Bar dataKey="cancelled" name="Cancelled" stackId="a" fill="#f43f5e" /><Bar dataKey="total" name="Total" fill="#2563eb" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
              ) : <EmptyState />}
            </Card>
            <Card title="Average wait by department (minutes)">
              {waits.data?.by_department?.length ? (
                <div className="h-64 p-4"><ResponsiveContainer><BarChart data={waits.data.by_department} layout="vertical"><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis type="number" tick={{ fontSize: 11 }} /><YAxis type="category" dataKey="department" width={120} tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="average_wait_minutes" name="Avg wait" fill="#8b5cf6" radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer></div>
              ) : <EmptyState title="No check-in/seen timestamps yet" />}
            </Card>
            <Card title="Lab turnaround by test (hours)">
              {labs.data?.by_test?.length ? (
                <div className="h-64 p-4"><ResponsiveContainer><BarChart data={labs.data.by_test}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="test_code" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="average_hours" name="Avg hours" fill="#0d9488" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
              ) : <EmptyState title="No completed lab orders" />}
            </Card>
            <Card title="Synthetic population — age bands" className="lg:col-span-2">
              {pop.data?.age_bands?.length ? (
                <div className="grid gap-4 p-4 lg:grid-cols-3">
                  <div className="h-56 lg:col-span-2"><ResponsiveContainer><BarChart data={pop.data.age_bands}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="label" /><YAxis allowDecimals={false} /><Tooltip /><Bar dataKey="count" name="Patients" fill="#2563eb" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
                  <div className="space-y-2 text-sm">{pop.data.gender.map((g: any) => <div key={g.label} className="flex justify-between rounded bg-slate-50 px-3 py-1.5"><span>{g.label}</span><b>{g.count}</b></div>)}<p className="text-xs text-slate-400">{pop.data.note}</p></div>
                </div>
              ) : <EmptyState />}
            </Card>
          </div>
          <div className="mt-4"><Alert kind="info">Data source: {overview.data.data_source}. Generated {new Date(overview.data.generated_at).toLocaleString()}.</Alert></div>
        </>
      )}
    </>
  );
}
