export type Intent =
  | "APPOINTMENTS_TODAY"
  | "PENDING_APPOINTMENTS"
  | "PATIENT_COUNT"
  | "LAB_BACKLOG"
  | "DAILY_SUMMARY"
  | "UTILIZATION"
  | "REVENUE"
  | "BOOK_APPOINTMENT"
  | "KNOWLEDGE"
  | "HELP";

const RULES: [Intent, RegExp][] = [
  ["BOOK_APPOINTMENT", /\b(book|schedule|make|arrange)\b.*\bappointment|\bappointment\b.*\b(book|schedule)\b|\bavailable slots?\b/i],
  // Policy / procedure questions are answered from approved documents (RAG), never from model memory.
  ["KNOWLEDGE", /\b(polic(y|ies)|procedures?|sop|guidelines?|runbook|protocol|rules?)\b|\bhow (do|should|can|long|late|soon|quickly)\b|\bwhat (happens|should)\b|\bwho (do|should)\b|\b(allowed|permitted|required) to\b|\b(escalat\w*|refunds?|late fee|no.?show fee|no.?shows|discounts?|approvals?|identifiers?|labell?ed|critical results?|consent types?)\b/i],
  ["DAILY_SUMMARY", /\b(summar|overview|how is today|today's operations|operations)\b/i],
  ["UTILIZATION", /\b(utili[sz]ation|completion rate|cancellation rate|no.?show|wait(ing)? time)\b/i],
  ["LAB_BACKLOG", /\b(lab|laboratory|backlog|test orders?|samples?)\b/i],
  ["PENDING_APPOINTMENTS", /\b(pending|upcoming|outstanding)\b.*\bappointments?\b|\bappointments?\b.*\bpending\b/i],
  ["APPOINTMENTS_TODAY", /\bappointments?\b.*\btoday\b|\btoday\b.*\bappointments?\b|\bschedul\w* today\b/i],
  ["PATIENT_COUNT", /\b(how many|number of|count|total)\b.*\bpatients?\b|\bpatients? registered\b/i],
  ["REVENUE", /\b(revenue|billing|invoices?|outstanding balance|collected|payments?)\b/i],
];

export function classify(message: string): Intent {
  for (const [intent, re] of RULES) if (re.test(message)) return intent;
  return "HELP";
}
