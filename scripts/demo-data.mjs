// Fictional interview used for the README screenshots (scripts/screenshots.mjs).
// The candidate, company and answers are made up; Claude's replies are canned so no API key is needed.
import { SAMPLE } from "../src/sample.js";

export const setup = SAMPLE;

const t0 = Date.UTC(2026, 11, 17, 9, 0, 0);
const lines = [
  ["You", "Thanks for joining, Priya. Walk me through your current role and what you own end to end."],
  ["Priya Sharma", "I'm a senior backend engineer at ShopCart on the checkout team. I own the order service and the payment-intent service, including on-call for both, and I work closely with the fraud team."],
  ["You", "Great. Tell me about the monolith-to-Kafka migration. What was your part specifically?"],
  ["Priya Sharma", "So we moved the order service off the monolith onto Kafka events. I was the tech lead on the order side. I wrote the design doc, split the order tables out of the shared database, and we ran both paths in parallel for about six weeks with a shadow consumer comparing results."],
  ["Priya Sharma", "Another team owned the Kafka platform itself, and the inventory service was migrated by a different squad."],
  ["You", "Your resume says checkout latency dropped 40 percent. How was that measured?"],
  ["Priya Sharma", "Yeah, it was a lot faster after. Checkout felt much snappier and the dashboards were way better, so I think it was around 40 percent overall."],
  ["You", "How do you guarantee idempotent processing in a payments flow?"],
  ["Priya Sharma", "Every payment request carries an idempotency key from the client. We store the key with the request hash and the result in Postgres in the same transaction as the ledger write, so a retry returns the stored result instead of charging again. On the Kafka side consumers are at-least-once, so the handlers dedupe on the event ID."],
];
export const session = {
  turns: lines.map(([speaker, text], i) => ({ id: `demo-${i}`, speaker, text, at: t0 + i * 45000 })),
  roleOverrides: {},
  suggestions: [],
  used: [],
  dismissed: [],
  plannedStatus: {},
  manualPlanned: {},
  signals: [],
  summary: "",
  scorecard: null,
};

// What Claude returns for "Suggest now".
export const suggestionReply = {
  answer_summary:
    "Idempotency keys stored with the request hash in the same transaction as the ledger write; consumers dedupe on event ID.",
  signals: [
    { kind: "strength", note: "Clear, correct idempotency design: key + request hash committed atomically with the ledger write." },
    { kind: "vague", note: "The 40% latency claim has no metric, baseline or percentile behind it." },
    { kind: "inconsistency", note: "Resume says she led the whole migration; she owned the order side only." },
  ],
  planned_status: [
    { id: "Q1", status: "covered" },
    { id: "Q2", status: "covered" },
    { id: "Q3", status: "covered" },
  ],
  suggestions: [
    {
      question: "If the same idempotency key arrives with a different request body, what does your service return, and why?",
      kind: "probe_deeper",
      why: "Tests whether she handles key reuse, a common double-charge bug.",
      planned_id: null,
    },
    {
      question: "Going back to the 40% figure: which metric was it, p50 or p99, and what was the baseline?",
      kind: "verify_profile",
      why: "The resume claim stayed unbacked when asked the first time.",
      planned_id: null,
    },
    {
      question: "Let's design a payouts service that can never pay a merchant twice. Where would you start?",
      kind: "planned_next",
      why: "Idempotency is covered; this builds on it naturally.",
      planned_id: "Q4",
    },
  ],
};

// What Claude returns for "Grade candidate".
export const scorecardReply = {
  recommendation: "lean_hire",
  overall_score: 3,
  summary:
    "Strong, specific fundamentals on payment idempotency and a credible migration story where she owned the order side. Impact claims are inflated and unmeasured; payouts design and incident handling weren't covered yet.",
  competencies: [
    { name: "Payments correctness", score: 4, evidence: "Atomic idempotency key + ledger write, request-hash check, consumer dedupe on event ID. Correct and unprompted." },
    { name: "Distributed systems", score: 3, evidence: "Shadow-consumer parallel run for six weeks shows good migration practice; Kafka internals not discussed." },
    { name: "Ownership and scope", score: 3, evidence: "Tech lead for the order side; clarified that Kafka and inventory were other teams', unlike the resume wording." },
    { name: "Measuring impact", score: 2, evidence: "Couldn't say which metric or baseline the 40% latency drop refers to." },
    { name: "Incident response", score: 0, evidence: "Not covered in this interview." },
  ],
  strengths: [
    "Precise, correct idempotency design for money movement",
    "Safe migration approach with a shadow consumer",
    "Honest about team boundaries when asked directly",
  ],
  concerns: [
    "Resume overstates ownership of the migration",
    "Impact numbers not backed by metrics",
  ],
  next_round_focus: [
    "System design: payouts that can never double-pay",
    "A production incident she led, start to finish",
    "How she measures performance work (percentiles, baselines)",
  ],
};
