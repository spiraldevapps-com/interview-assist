// Sample data for trying the extension ("Load sample interview" in Setup).
export const SAMPLE = {
  role: `Senior Backend Engineer, Payments Platform.
Owns services that move money: ledger, payouts, idempotent payment APIs. Must have: distributed systems in production, Go or Java, strong data consistency instincts, on-call ownership. Nice to have: Kafka, Postgres at scale, PCI experience.`,
  profile: `Priya Sharma — 7 years experience.
- Backend Engineer II → Senior, ShopCart (2021–now): "Led migration of order service from monolith to event-driven microservices on Kafka; reduced checkout latency 40%." Go, Postgres, Kafka, Kubernetes.
- Software Engineer, FinServe (2018–2021): built reconciliation jobs in Java/Spring for card settlements.
- B.Tech Computer Science.`,
  questions: `# Background
Walk me through your current role and what you own end to end.
# Distributed systems
Tell me about the monolith-to-Kafka migration. What was your part specifically?
How do you guarantee exactly-once or idempotent processing in a payments flow?
# Design
How would you design a payouts service that can never pay a merchant twice?
# Operations
Describe a production incident you led. What did you change afterwards?
# Wrap-up
What questions do you have for us?`,
  notes: `Verify ownership on the Kafka migration (led vs. participated). Probe how the 40% latency number was measured. Check depth on reconciliation and data consistency.`,
};
