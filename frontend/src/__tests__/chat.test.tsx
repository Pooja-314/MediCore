import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatPanel } from "@/features/ai-assistant/ChatPanel";

vi.mock("@/lib/api", () => ({
  api: vi.fn(async (path: string) => {
    if (path === "/ai/chat")
      return { id: "i1", conversationId: "c1", answer: "There are 7 appointments scheduled today.", provider: "mock", status: "ok", degraded: false, latencyMs: 12, sources: [{ type: "database", description: "Aggregate counts (hospital scope)", link: "/dashboard" }] };
    return {};
  }),
}));

describe("ChatPanel", () => {
  it("sends a suggested question and renders a grounded answer with sources", async () => {
    render(<ChatPanel onBook={() => undefined} />);
    await userEvent.click(screen.getByText("How many appointments are scheduled today?"));
    await waitFor(() => expect(screen.getByText(/7 appointments scheduled today/)).toBeInTheDocument(), { timeout: 3000 });
    expect(screen.getByText(/Aggregate counts/)).toBeInTheDocument();
    expect(screen.getByLabelText("Helpful")).toBeInTheDocument();
  });

  it("disables send for empty input", () => {
    render(<ChatPanel onBook={() => undefined} />);
    expect(screen.getByLabelText("Send")).toBeDisabled();
  });
});

import { ModeBadge } from "@/features/ai-assistant/ChatPanel";

describe("ModeBadge (honest answer provenance)", () => {
  it("labels live LLM answers with provider and model", () => {
    render(<ModeBadge meta={{ mode: "live", provider: "groq", model: "llama-3.1-8b-instant" }} />);
    expect(screen.getByText("Live LLM · groq / llama-3.1-8b-instant")).toBeInTheDocument();
  });
  it("never labels a mock answer as live", () => {
    render(<ModeBadge meta={{ mode: "mock", provider: "mock" }} />);
    expect(screen.getByText("Mock (no LLM configured)")).toBeInTheDocument();
    expect(screen.queryByText(/Live LLM/)).toBeNull();
  });
  it("explains fallbacks with the reason", () => {
    render(<ModeBadge meta={{ mode: "fallback", provider: "mock", fallbackReason: "rate_limited" }} />);
    expect(screen.getByText(/LLM provider failed.*rate limited/)).toBeInTheDocument();
  });
});
