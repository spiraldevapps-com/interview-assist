// Calls Claude to turn the interview so far into suggested next questions.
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

const INSTRUCTIONS = `You are a silent copilot for a job interviewer during a live video interview. You read the live transcript and suggest the single best next questions for the interviewer to ask.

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

    const params = {
      model: this.model,
      max_tokens: 16000,
      system: [{ type: "text", text: systemPrompt(setup), cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: userText }],
      output_config: {
        effort: this.effort,
        format: { type: "json_schema", schema: SUGGESTION_SCHEMA },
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
