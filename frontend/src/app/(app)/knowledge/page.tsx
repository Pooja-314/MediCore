"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api, qs } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtDate, titleCase } from "@/lib/format";
import { Badge, Button, Card, EmptyState, ErrorState, Modal, PageHeader, Spinner } from "@/components/ui";

interface Doc { id: string; slug: string; title: string; source: string; version: number; status: string; accessRoles: string[]; riskFlags: string[]; updatedAt: string; _count: { chunks: number } }
interface Passage { ref: number; slug: string; title: string; chunkIndex: number; text: string; score: number; retrieval: string }

export default function KnowledgePage() {
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const docs = useQuery({ queryKey: ["knowledge-docs"], queryFn: () => api<Doc[]>("/knowledge/documents") });
  const search = useQuery({ queryKey: ["knowledge-search", query], queryFn: () => api<{ passages: Passage[]; embeddingVersion: string }>(`/knowledge/search${qs({ q: query, k: 5 })}`), enabled: query.length >= 2 });
  const openDoc = docs.data?.find((d) => d.slug === openSlug);
  const full = useQuery({ queryKey: ["knowledge-doc", openDoc?.id], queryFn: () => api<{ content: string }>(`/knowledge/documents/${openDoc!.id}`), enabled: !!openDoc });

  // Deep link from assistant citations: /knowledge?doc=<slug>
  useEffect(() => {
    const slug = new URLSearchParams(window.location.search).get("doc");
    if (slug) setOpenSlug(slug);
  }, []);

  return (
    <>
      <PageHeader title="Knowledge base" subtitle="Approved policies and SOPs. You only see documents your role is permitted to read; the assistant cites these passages." />
      <Card className="mb-6">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
          <label htmlFor="kq" className="sr-only">Search the knowledge base</label>
          <input id="kq" className="input flex-1" placeholder="e.g. How late can a patient cancel?" value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} />
          <Button type="submit" disabled={q.trim().length < 2}><Search className="h-4 w-4" /> Search</Button>
        </form>
        {search.isFetching ? <Spinner label="Searching…" /> : search.error ? <ErrorState error={search.error} /> : search.data && (
          search.data.passages.length === 0 ? <p className="mt-4 text-sm text-slate-500">No approved document matches this question for your role.</p> : (
            <ol className="mt-4 space-y-3" aria-label="Search results">
              {search.data.passages.map((p) => (
                <li key={`${p.slug}-${p.chunkIndex}`} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => setOpenSlug(p.slug)}>[{p.ref}] {p.title}</button>
                    <span className="text-xs text-slate-500">section {p.chunkIndex + 1} · {p.retrieval} · score {p.score}</span>
                  </div>
                  <p className="mt-1 line-clamp-3 whitespace-pre-line text-sm text-slate-700">{p.text}</p>
                </li>
              ))}
            </ol>
          )
        )}
      </Card>
      <Card title="Documents">
        {docs.isLoading ? <Spinner /> : docs.error ? <ErrorState error={docs.error} /> : !docs.data?.length ? <EmptyState title="No documents" text="Run `npm run knowledge:ingest` in the backend to load the approved documents." /> : (
          <ul className="divide-y divide-slate-100">
            {docs.data.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <button type="button" className="font-medium text-slate-900 hover:underline" onClick={() => setOpenSlug(d.slug)}>{d.title}</button>
                  <p className="text-xs text-slate-500">{d.source} · v{d.version} · {d._count.chunks} chunks · updated {fmtDate(d.updatedAt)}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {d.status !== "ACTIVE" && <Badge color="gray">{d.status}</Badge>}
                  {d.riskFlags.length > 0 && <Badge color="red">flagged: {d.riskFlags.join(", ")}</Badge>}
                  {user?.role === "ADMIN" && d.accessRoles.map((r) => <Badge key={r} color="blue">{titleCase(r)}</Badge>)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Modal open={!!openSlug} onClose={() => setOpenSlug(null)} title={openDoc?.title ?? "Document"} wide>
        {!openDoc ? <p className="text-sm text-slate-500">This document is not available for your role.</p> : full.isLoading ? <Spinner /> : full.error ? <ErrorState error={full.error} /> : (
          <article className="max-h-[60vh] overflow-y-auto whitespace-pre-line text-sm leading-6 text-slate-800">{full.data?.content}</article>
        )}
      </Modal>
    </>
  );
}
