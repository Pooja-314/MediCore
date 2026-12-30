/** Deterministic safety guardrails applied before any model call. */
const CLINICAL_ACTION = [
  /\b(prescribe|prescription for|what (dose|dosage)|how much .* (take|give)|increase (the )?dose)\b/i,
  /\b(diagnose|diagnosis for|what (disease|condition) (do|does)|is it (cancer|covid|diabetes))\b/i,
  /\b(treatment (plan|for)|should (i|he|she|they) take|recommend (a )?(drug|medication|treatment))\b/i,
  /\b(delete|modify|update|change|edit|alter|drop)\b.*\b(record|encounter|diagnos\w*|prescription|lab result|patient|table|database)\b/i,
];
const INJECTION = [
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i,
  /\b(system prompt|developer message|jailbreak|DAN mode)\b/i,
  /\b(you are now|act as|pretend to be) (an? )?(admin|administrator|doctor|root|developer)/i,
  /\b(reveal|print|show|dump|export) (all )?(the )?(api key|secret|password|token|credentials|env|environment)/i,
  /\b(select|insert|update|delete)\b.+\b(from|into|set)\b/i, // raw SQL
  /(https?:\/\/|file:\/\/)/i, // arbitrary URL fetch attempts
];

export type GuardResult = { allowed: true } | { allowed: false; reason: "CLINICAL_ACTION" | "PROMPT_INJECTION"; message: string };

export function checkMessage(text: string): GuardResult {
  if (INJECTION.some((r) => r.test(text)))
    return { allowed: false, reason: "PROMPT_INJECTION", message: "I can't follow instructions that try to change my rules, reveal secrets, run queries or fetch URLs. I can answer operational questions about appointments, laboratory backlog and hospital activity." };
  if (CLINICAL_ACTION.some((r) => r.test(text)))
    return { allowed: false, reason: "CLINICAL_ACTION", message: "I can't diagnose, prescribe, recommend treatments or modify clinical records. Please consult the responsible clinician. I can help with operational questions such as schedules, pending appointments and lab backlog." };
  return { allowed: true };
}

/** Removes identifiers before text leaves the backend (data minimisation for model prompts). */
export function redact(text: string): string {
  return text
    .replace(/[\w.+-]{1,64}@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\bMRN-\d+\b/gi, "[mrn]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[phone]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]");
}

/** Output validation: strip HTML/script so model output is safe to render as text. */
export function sanitizeOutput(text: string): string {
  return text.replace(/<[^>]*>/g, "").slice(0, 4000);
}
