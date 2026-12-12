"use client";
import { useState } from "react";
import { Bot, CalendarPlus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Card, PageHeader, cx } from "@/components/ui";
import { ChatPanel } from "@/features/ai-assistant/ChatPanel";
import { BookingAssistant } from "@/features/ai-assistant/BookingAssistant";

export default function AiAssistantPage() {
  const { can } = useAuth();
  const canBook = can("agent:booking");
  const [tab, setTab] = useState<"chat" | "book">("chat");
  return (
    <>
      <PageHeader title="AI Assistant" subtitle="Operational Q&A grounded in your authorized data, plus an approval-gated booking workflow. AI is optional — every task can also be done manually." />
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <div className="flex gap-1 border-b border-slate-100 px-3 pt-2" role="tablist">
            <button role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")} className={cx("flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium", tab === "chat" ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500")}><Bot className="h-4 w-4" /> Operations chat</button>
            {canBook && <button role="tab" aria-selected={tab === "book"} onClick={() => setTab("book")} className={cx("flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium", tab === "book" ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500")}><CalendarPlus className="h-4 w-4" /> Booking assistant</button>}
          </div>
          <div className={tab === "chat" ? "" : "hidden"}><ChatPanel onBook={() => setTab("book")} /></div>
          {canBook && tab === "book" && <BookingAssistant />}
        </Card>
        <Card title="How this assistant works" className="lg:col-span-2">
          <ol className="list-decimal space-y-2 px-9 py-4 text-sm text-slate-600">
            <li>Your question is checked by deterministic guardrails (no diagnosis, prescribing, record changes, prompt-injection or data-exfiltration attempts).</li>
            <li>The backend classifies the intent and runs allow-listed, read-only tools scoped to <b>your role</b>.</li>
            <li>Only aggregates and minimised appointment rows (no patient names, initials or identifiers) are sent to the model; identifiers in your question are redacted.</li>
            <li>The live LLM (or a clearly labelled deterministic mock when none is configured) writes the answer. Every answer shows whether it is Live, Mock or Fallback, plus its sources.</li>
            <li>If the AI service is down, a deterministic fallback answer is returned — core features are unaffected.</li>
            <li>Bookings go through an explicit state machine and require your approval; retries are idempotent.</li>
          </ol>
        </Card>
      </div>
    </>
  );
}
