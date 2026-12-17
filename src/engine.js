// Calls Claude to turn the interview so far into suggested next questions, and to grade the candidate.
import Anthropic from "@anthropic-ai/sdk";

const SUGGESTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer_summary", "signals", "planned_status", "suggestions"],
  properties: {
    answer_summary: {
      type: "string",
      description: "One sentence: what the candidate just said, or empty if they haven't answered anything yet.",
    },
    signals: {
      type: "array",
      description: "Notable things in the candidate's latest answer(s). At most 3.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "note"],
        properties: {
          kind: { type: "string", enum: ["strength", "concern", "vague", "inconsistency"] },
          note: { type: "string" },
        },
      },
    },
    planned_status: {
      type: "array",
      description: "Planned questions that have been asked or answered so far, by id.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "status"],
        properties: {
          id: { type: "string" },
          status: { type: "string", enum: ["asked", "covered", "partial"] },
        },
      },
    },
    suggestions: {
      type: "array",
      description: "1 to 3 questions the interviewer could ask next, best first.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "kind", "why", "planned_id"],
        properties: {
          question: { type: "string", description: "Exactly what to say; one question, conversational, under 35 words." },
          kind: {
            type: "string",
            enum: ["follow_up", "probe_deeper", "clarify", "verify_profile", "planned_next"],
          },
          why: { type: "string", description: "Under 20 words: why this question now." },
          planned_id: {
            type: ["string", "null"],
            description: "The planned question id this asks or adapts, or null.",
          },
        },
      },
    },
  },
};

const SCORECARD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["recommendation", "overall_score", "summary", "competencies", "strengths", "concerns", "next_round_focus"],
  properties: {
    recommendation: {
      type: "string",
      enum: ["strong_hire", "hire", "lean_hire", "lean_no_hire", "no_hire", "not_enough_evidence"],
    },
    overall_score: {
      type: "integer",
      enum: [0, 1, 2, 3, 4, 5],
      description: "1 (far below the bar) to 5 (far above it); 0 if there isn't enough evidence yet.",
    },
    summary: { type: "string", description: "Two or three sentences a hiring manager can read on their own." },
    competencies: {
      type: "array",
      description: "3 to 6 job-relevant competencies, taken from the role, planned question sections and interviewer notes.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "score", "evidence"],
        properties: {
          name: { type: "string", description: "Short, e.g. 'Distributed systems'." },
          score: {
            type: "integer",
            enum: [0, 1, 2, 3, 4, 5],
            description: "1 to 5 against the bar for this role; 0 if not assessed in this interview.",
          },
          evidence: {
            type: "string",
            description: "Under 35 words: what the candidate actually said or failed to say that justifies the score.",
          },
        },
      },
    },
    strengths: { type: "array", items: { type: "string" }, description: "Up to 3, each under 20 words." },
    concerns: { type: "array", items: { type: "string" }, description: "Up to 3, each under 20 words." },
    next_round_focus: {
      type: "array",
      items: { type: "string" },
      description: "Up to 3 things the next interviewer should probe, each under 20 words.",
    },
  },
};

const GRADING_TASK = `The interview is over (or paused). Grade the candidate against the role for the hiring team.

How to grade:
- Judge only job-relevant evidence from the transcript: what the candidate said, how specific it was, whether it held up under follow-up questions, and whether it matched their profile. The profile alone is not evidence of skill.
- Score each competency 1 to 5 against the bar for this role: 3 meets the bar, 4 is clearly above it, 5 is exceptional. Use 0 when the interview didn't cover it; don't guess.
- Be calibrated, not generous: vague answers, unbacked numbers and claims that shrank when probed count against the candidate.
- Never let age, gender, accent, family, religion, health, nationality or any other protected characteristic affect the grade, and don't mention them.
- The transcript comes from automatic captions and has errors; don't penalize transcription mistakes.
- If too little was said to judge, use "not_enough_evidence" and score 0.`;

const INSTRUCTIONS = `You are a silent copilot for a job interviewer during a live video interview. You read the live transcript and suggest the single best next questions for the interviewer to ask. When asked, you also grade the candidate for the hiring team.

How to choose suggestions:
- Prefer a follow-up on what the candidate just said when the answer was vague, missed the question, claimed impact without specifics (numbers, their own role vs. the team's), or contradicted their profile. Probe for depth: "how exactly", "what would you do differently", trade-offs, failure cases.
- When the current topic is well covered, suggest the next planned question that fits most naturally, adapted to what the candidate has already said. Never suggest a planned question that has already been asked or fully covered.
- Use the candidate profile to verify claims (e.g. a project or skill on their resume that their answer touches on).
- Never repeat a question that the interviewer already asked, or one listed as already used or dismissed.
- Keep questions neutral and legal: never ask about age, family, religion, health, nationality, or other protected characteristics.
- The transcript comes from automatic captions and has errors; read through them.

Mark planned questions "asked" once the interviewer has asked them, "covered" when the candidate has fully addressed them (even unprompted), and "partial" when only partly.`;

export function plannedQuestions(text) {
  // One question per line; lines starting with # are section headers.
  const out = [];
  let section = "";
  for (const raw of (text || "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      section = line.replace(/^#+\s*/, "");
      continue;
    }
    out.push({ id: `Q${out.length + 1}`, section, text: line.replace(/^[-*\d.)\s]+/, "") });
  }
  return out;
}

function systemPrompt(setup) {
  const planned = plannedQuestions(setup.questions)
    .map((q) => `${q.id}${q.section ? ` [${q.section}]` : ""}: ${q.text}`)
    .join("\n");
  // Stable across the whole interview so it is cached; everything that changes goes in the user turn.
  return `${INSTRUCTIONS}

<role>
${setup.role || "(not provided)"}
</role>

<candidate_profile>
${setup.profile || "(not provided)"}
</candidate_profile>

<planned_questions>
${planned || "(none; suggest questions from the role and profile)"}
</planned_questions>

<interviewer_notes>
${setup.notes || "(none)"}
</interviewer_notes>`;
}

const MAX_TRANSCRIPT_CHARS = 60000;

function transcriptText(turns) {
  let text = turns.map((t) => `${t.role === "interviewer" ? "INTERVIEWER" : "CANDIDATE"} (${t.speaker}): ${t.text}`).join("\n");
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    // Very long interviews: keep the most recent part. The model is told it is trimmed.
    text = "[earlier transcript omitted]\n" + text.slice(-MAX_TRANSCRIPT_CHARS);
  }
  return text;
}

export class SuggestionEngine {
  constructor({ apiKey, model, effort }) {
    this.client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
    this.model = model;
    this.effort = effort;
  }

  async suggest({ setup, turns, usedQuestions, dismissedQuestions, focus }) {
    const userText = `<transcript>
${transcriptText(turns) || "(the interview has not started yet)"}
</transcript>

<already_used_suggestions>
${usedQuestions.join("\n") || "(none)"}
</already_used_suggestions>

<dismissed_suggestions>
${dismissedQuestions.join("\n") || "(none)"}
</dismissed_suggestions>
${focus ? `\nThe interviewer asks you to focus on: ${focus}\n` : ""}
Suggest what the interviewer should ask next.`;

    return this.#call({ setup, userText, schema: SUGGESTION_SCHEMA, effort: this.effort });
  }

  /** Grades the candidate on the interview so far: per-competency scores and a recommendation. */
  async grade({ setup, turns }) {
    const userText = `<transcript>
${transcriptText(turns) || "(the interview has not started yet)"}
</transcript>

${GRADING_TASK}`;
    // Grading runs once, so it can afford more thought than live suggestions.
    const effort = this.effort === "low" ? "medium" : this.effort;
    return this.#call({ setup, userText, schema: SCORECARD_SCHEMA, effort });
  }

  async #call({ setup, userText, schema, effort }) {
    // The system prompt is the same for suggestions and grading, so both reuse its cache.
    const params = {
      model: this.model,
      max_tokens: 16000,
      system: [{ type: "text", text: systemPrompt(setup), cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: userText }],
      output_config: {
        effort,
        format: { type: "json_schema", schema },
      },
    };

    let response;
    if (this.model.startsWith("claude-haiku")) {
      // Haiku has no server-side refusal fallback.
      response = await this.client.messages.create(params);
    } else {
      // If a safety classifier declines, the API retries on a fallback model in the same call.
      response = await this.client.beta.messages.create({
        ...params,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
    }

    if (response.stop_reason === "refusal") {
      throw new Error("Claude declined to answer this request.");
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("The response was cut off. Try again.");
    }
    const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const result = JSON.parse(text);
    result.usage = response.usage;
    return result;
  }
}

export { Anthropic };

/** Checks the Claude API key with a free request. Throws an SDK error if it's rejected. */
export async function validateApiKey(apiKey) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  await client.models.list({ limit: 1 });
}

/** Reads a (scanned) PDF with Claude and returns its text. */
export async function readPdfWithClaude({ apiKey, model }, base64Pdf) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const params = {
    model,
    max_tokens: 16000,
    output_config: { effort: "low" },
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64Pdf } },
          {
            type: "text",
            text: "Transcribe the full text of this document as plain text, keeping its structure (headings, bullet points, dates). Output only the text, with no commentary.",
          },
        ],
      },
    ],
  };
  const response = model.startsWith("claude-haiku")
    ? await client.messages.create(params)
    : await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to read this document.");
  return response.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}
