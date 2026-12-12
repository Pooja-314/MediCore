"use client";
import { useState } from "react";
import { CreditCard, IndianRupee, Plus, Receipt, Wallet } from "lucide-react";
import { api, newKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useItem, useList, useMutate } from "@/hooks/useApi";
import { fmtDate, fmtDateTime, fmtMoney, fullName, titleCase } from "@/lib/format";
import { Alert, Badge, Button, Card, DataTable, DetailRow, ErrorState, Field, Modal, PageHeader, Pagination, Spinner, StatCard } from "@/components/ui";
import { InvoiceForm } from "@/features/billing/InvoiceForm";

export default function BillingPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const q = useList("invoices", "/invoices", { page, pageSize: 15, status });
  const create = useMutate((b: any) => api("/invoices", { method: "POST", body: b }), ["invoices", "dashboard"]);
  const t = q.data?.meta?.totals;
  return (
    <>
      <PageHeader title="Billing" subtitle="Invoices, payments and outstanding balances" actions={can("invoice:manage") && <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> Generate invoice</Button>} />
      {t && (
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <StatCard label="Billed" value={fmtMoney(t.billed)} icon={Receipt} />
          <StatCard label="Collected" value={fmtMoney(t.collected)} icon={Wallet} tone="green" />
          <StatCard label="Outstanding" value={fmtMoney(t.outstanding)} icon={IndianRupee} tone="amber" />
        </div>
      )}
      <Card>
        <div className="border-b border-slate-100 p-4">
          <select aria-label="Status" className="input sm:w-52" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All invoices</option>
            {["ISSUED", "PARTIALLY_PAID", "PAID", "VOID"].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </select>
        </div>
        {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} /> : (
          <>
            <DataTable
              rows={q.data!.data}
              onRowClick={(i: any) => setSelected(i.id)}
              columns={[
                { header: "Invoice", cell: (i: any) => (<div><p className="font-mono text-xs font-medium">{i.invoiceNumber}</p><p className="text-xs text-slate-500">{fmtDate(i.issuedAt)}</p></div>) },
                { header: "Patient", cell: (i: any) => fullName(i.patient) },
                { header: "Total", cell: (i: any) => fmtMoney(i.total) },
                { header: "Balance", cell: (i: any) => <span className={i.balance > 0 ? "font-medium text-amber-700" : ""}>{fmtMoney(i.balance)}</span> },
                { header: "Status", cell: (i: any) => <Badge>{i.status}</Badge> },
              ]}
            />
            <Pagination meta={q.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Generate invoice" wide>
        <InvoiceForm onSubmit={async (v) => { const inv: any = await create.mutateAsync(v); setCreateOpen(false); setSelected(inv.id); }} />
      </Modal>
      <Modal open={!!selected} onClose={() => setSelected(null)} title="Invoice details" wide>
        {selected && <InvoiceDetail id={selected} />}
      </Modal>
    </>
  );
}

function InvoiceDetail({ id }: { id: string }) {
  const { can } = useAuth();
  const q = useItem<any>("invoice", `/invoices/${id}`);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("CASH");
  const [payKey, setPayKey] = useState(newKey); // one key per payment; double-clicks/retries reuse it
  const pay = useMutate((b: any) => api("/payments", { method: "POST", body: b, headers: { "Idempotency-Key": payKey } }), ["invoice", "invoices", "dashboard"]);
  const voidInv = useMutate(() => api(`/invoices/${id}/void`, { method: "PATCH" }), ["invoice", "invoices"]);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} />;
  const i = q.data;
  const payable = ["ISSUED", "PARTIALLY_PAID"].includes(i.status);
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div><p className="font-mono text-sm font-semibold">{i.invoiceNumber}</p><p className="text-xs text-slate-500">{fullName(i.patient)} · {i.patient.mrn}</p></div>
        <Badge>{i.status}</Badge>
      </div>
      <DataTable rows={i.items} columns={[{ header: "Item", cell: (x: any) => x.description }, { header: "Qty", cell: (x: any) => x.quantity }, { header: "Unit", cell: (x: any) => fmtMoney(x.unitPrice) }, { header: "Amount", cell: (x: any) => fmtMoney(x.amount) }]} />
      <dl className="divide-y divide-slate-100 rounded-lg bg-slate-50 px-4">
        <DetailRow label="Subtotal" value={fmtMoney(i.subtotal)} />
        <DetailRow label="Tax" value={fmtMoney(i.tax)} />
        <DetailRow label="Total" value={fmtMoney(i.total)} />
        <DetailRow label="Paid" value={fmtMoney(i.amountPaid)} />
        <DetailRow label="Outstanding" value={<span className="text-amber-700">{fmtMoney(i.balance)}</span>} />
      </dl>
      {i.payments.length > 0 && (
        <div>
          <p className="label">Payments</p>
          <ul className="space-y-1 text-sm">{i.payments.map((p: any) => <li key={p.id} className="flex justify-between"><span>{fmtDateTime(p.paidAt)} · {titleCase(p.method)}</span><span>{fmtMoney(p.amount)}</span></li>)}</ul>
        </div>
      )}
      {payable && can("payment:manage") && (
        <div className="rounded-lg border border-slate-200 p-4">
          <p className="mb-3 flex items-center gap-2 text-sm font-semibold"><CreditCard className="h-4 w-4 text-teal-600" /> Record payment</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Amount" htmlFor="amt"><input id="amt" type="number" step="0.01" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(i.balance)} /></Field>
            <Field label="Method" htmlFor="meth"><select id="meth" className="input" value={method} onChange={(e) => setMethod(e.target.value)}>{["CASH", "CARD", "UPI", "INSURANCE", "BANK_TRANSFER"].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}</select></Field>
            <div className="flex items-end"><Button variant="teal" className="w-full" loading={pay.isPending} disabled={!(Number(amount) > 0)} onClick={async () => { try { await pay.mutateAsync({ invoiceId: i.id, amount: Number(amount), method }); setAmount(""); setPayKey(newKey()); } catch { /* shown */ } }}>Record</Button></div>
          </div>
          {pay.isError && <div className="mt-3"><Alert>{(pay.error as any).message}</Alert></div>}
        </div>
      )}
      {can("invoice:manage") && Number(i.amountPaid) === 0 && i.status !== "VOID" && <Button variant="ghost" onClick={() => confirm("Void this invoice?") && voidInv.mutate(undefined)}>Void invoice</Button>}
    </div>
  );
}
