"use client";
import { useEffect, useRef, useState } from "react";
import { Bot, Database, Send, Square, ThumbsDown, ThumbsUp, User } from "lucide-react";
import { api } from "@/lib/api";
import { Badge, Button, cx } from "@/components/ui";

export interface Msg {
  role: "user" | "assistant";
  text: string;
  shown?: string;
  meta?: any;
  error?: boolean;
}

export const SUGGESTIONS = [
  "How many appointments are scheduled today?",
  "Which appointments are pending?",
  "How many patients are registered?",
  "What is the laboratory backlog?",
  "Summarize today's hospital operations",
  "Show appointment utilization statistics",
  "How late can a patient cancel an appointment?",
];

export function ChatPanel({ onBook }: { onBook: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [msgs]);

  // Progressive rendering of the answer (word by word) for a streaming-like experience.
  const reveal = (idx: number, full: string) => {
    const words = full.split(" ");
    let i = 0;
    const t = setInterval(() => {
      i += 2;
      setMsgs((m) => m.map((x, j) => (j === idx ? { ...x, shown: words.slice(0, i).join(" ") } : x)));
      if (i >= words.length) clearInterval(t);
    }, 30);
  };

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    const idx = msgs.length + 1;
    setMsgs((m) => [...m, { role: "user", text: q }]);
    try {
      const r = await api<any>("/ai/chat", { method: "POST", body: { message: q, conversationId }, signal: ctrl.signal });
      setConversationId(r.conversationId);
      setMsgs((m) => [...m, { role: "assistant", text: r.answer, shown: "", meta: r }]);
      reveal(idx, r.answer);
    } catch (e: any) {
      const text = e?.name === "AbortError" ? "Request cancelled." : e.message ?? "The assistant is unavailable. All other MediCore features continue to work.";
      setMsgs((m) => [...m, { role: "assistant", text, shown: text, error: true }]);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const feedback = async (i: number, rating: 1 | -1) => {
    const m = msgs[i];
    if (!m.meta?.id) return;
    const note = rating === -1 ? window.prompt("What was wrong or what is the correct answer? (optional)") ?? undefined : undefined;
    await api(`/ai/interactions/${m.meta.id}/feedback`, { method: "POST", body: { rating, note } }).catch(() => undefined);
    setMsgs((all) => all.map((x, j) => (j === i ? { ...x, meta: { ...x.meta, feedback: rating } } : x)));
  };

  return (
    <div className="flex h-[640px] flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto p-5" aria-live="polite">
        {!msgs.length && (
          <div className="py-6 text-center">
            <Bot className="mx-auto h-10 w-10 text-brand-500" />
            <p className="mt-2 text-sm font-medium text-slate-700">Ask about today&apos;s hospital operations</p>
            <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">Answers are grounded in records you are authorized to see. The assistant cannot diagnose, prescribe or change clinical records.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)} className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:border-brand-300 hover:bg-brand-50">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={cx("flex gap-3", m.role === "user" && "flex-row-reverse")}>
            <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-full", m.role === "user" ? "bg-brand-100 text-brand-700" : "bg-teal-100 text-teal-700")}>
              {m.role === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
            </span>
            <div className={cx("max-w-[80%] rounded-2xl px-4 py-2.5 text-sm", m.role === "user" ? "bg-brand-600 text-white" : m.error ? "bg-rose-50 text-rose-800" : "bg-slate-100 text-slate-800")}>
              <p className="whitespace-pre-wrap">{m.role === "user" ? m.text : m.shown ?? m.text}</p>
              {m.meta && (
                <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
                  {m.meta.sources?.length > 0 && (
                    <div>
                      <p className="flex items-center gap-1 text-[11px] font-semibold uppercase text-slate-500"><Database className="h-3 w-3" /> Sources</p>
                      <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
                        {m.meta.sources.map((s: any, k: number) => (
                          <li key={k}>
                            • {s.description}
                            {s.count !== undefined && ` (${s.count})`}{" "}
                            {s.link && <a className="text-brand-600 hover:underline" href={s.link}>open</a>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <ModeBadge meta={m.meta} />
                    {m.meta.intent === "KNOWLEDGE" && m.meta.citations?.length > 0 && <span>Grounded in {m.meta.citations.length} cited passage{m.meta.citations.length > 1 ? "s" : ""}</span>}
                    <span>{m.meta.latencyMs} ms</span>
                    <span className="ml-auto flex gap-1">
                      <button aria-label="Helpful" onClick={() => feedback(i, 1)} className={cx("rounded p-1 hover:bg-white", m.meta.feedback === 1 && "text-emerald-600")}><ThumbsUp className="h-3.5 w-3.5" /></button>
                      <button aria-label="Not helpful" onClick={() => feedback(i, -1)} className={cx("rounded p-1 hover:bg-white", m.meta.feedback === -1 && "text-rose-600")}><ThumbsDown className="h-3.5 w-3.5" /></button>
                    </span>
                  </div>
                  {m.meta.suggestedAction && <Button variant="teal" className="text-xs" onClick={onBook}>{m.meta.suggestedAction.label}</Button>}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && <p className="text-xs text-slate-400">Assistant is retrieving authorized data…</p>}
        <div ref={endRef} />
      </div>
      <form
        className="flex gap-2 border-t border-slate-100 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <input aria-label="Message" className="input" placeholder="Ask an operational question…" value={input} maxLength={1000} onChange={(e) => setInput(e.target.value)} />
        {busy ? (
          <Button type="button" variant="secondary" onClick={() => abortRef.current?.abort()} aria-label="Cancel request"><Square className="h-4 w-4" /></Button>
        ) : (
          <Button type="submit" disabled={!input.trim()} aria-label="Send"><Send className="h-4 w-4" /></Button>
        )}
      </form>
    </div>
  );
}

const MODE_LABEL: Record<string, { text: string; color: "teal" | "blue" | "amber" | "gray"; note?: string }> = {
  live: { text: "Live LLM", color: "teal" },
  mock: { text: "Mock (no LLM configured)", color: "gray", note: "Deterministic template answer — no external model was called" },
  fallback: { text: "Fallback", color: "amber", note: "The LLM provider failed; a deterministic template answered" },
  template: { text: "Fallback", color: "amber", note: "AI service unavailable; a deterministic template answered" },
  guardrail: { text: "Guardrail", color: "amber" },
  policy: { text: "Access policy", color: "amber" },
  workflow: { text: "Workflow", color: "blue" },
};

/** Always states truthfully how an answer was produced (live model vs mock/fallback template). */
export function ModeBadge({ meta }: { meta: any }) {
  const mode = meta.mode ?? (meta.status === "refused" ? "guardrail" : meta.degraded ? "template" : "mock");
  const m = meta.intent === "KNOWLEDGE" && mode === "policy" ? { text: "No approved source", color: "amber" as const, note: undefined } : (MODE_LABEL[mode] ?? MODE_LABEL.mock);
  return (
    <>
      <Badge color={m.color}>{mode === "live" ? `${m.text} · ${meta.provider}${meta.model ? ` / ${meta.model}` : ""}` : m.text}</Badge>
      {m.note && <span>{m.note}{meta.fallbackReason ? ` (${meta.fallbackReason.replace(/_/g, " ")})` : ""}</span>}
    </>
  );
}
