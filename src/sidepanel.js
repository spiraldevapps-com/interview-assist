import { SuggestionEngine, plannedQuestions, Anthropic, validateApiKey } from "./engine.js";
import { SAMPLE } from "./sample.js";
import { AudioTranscriber, MIC_SPEAKER } from "./audio.js";
import { GeminiTranscriber } from "./gemini-live.js";
import { fileToText } from "./pdf.js";
import { watchUser, isAllowed, signInWithGoogle, signOut, isSignInConfigured, isFirebaseConfigured } from "./firebase.js";

// ---------- storage (chrome.storage.local, or localStorage when opened as a plain page) ----------
const hasChrome = typeof chrome !== "undefined" && chrome.storage?.local;
const store = {
  async get(key, fallback) {
    if (hasChrome) return (await chrome.storage.local.get(key))[key] ?? fallback;
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  },
  async set(key, value) {
    if (hasChrome) return chrome.storage.local.set({ [key]: value });
    localStorage.setItem(key, JSON.stringify(value));
  },
};

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "claude-opus-5-5",
  effort: "low",
  interviewers: "You",
  pauseSec: "3",
  auto: true,
  source: "captions", // "captions" (Meet CC) | "gemini" (tab + mic via Gemini Live) | "audio" (tab + mic via Deepgram)
  deepgramKey: "",
  sttLanguage: "en",
};
const EMPTY_SETUP = { role: "", profile: "", questions: "", notes: "" };
const emptySession = () => ({
  turns: [], // { id, speaker, text, at }
  roleOverrides: {}, // speaker -> "interviewer" | "candidate"
  suggestions: [],
  used: [],
  dismissed: [],
  plannedStatus: {}, // Q1 -> asked | covered | partial
  manualPlanned: {}, // Q1 -> true when the interviewer ticked it
  signals: [],
  summary: "",
  scorecard: null, // last grade: SCORECARD_SCHEMA result + gradedAt, turnCount
});

let settings, setup, session;

// ---------- helpers ----------
const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
let saveTimer;
function saveSession() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set("session", session), 400);
}

function roleOf(speaker) {
  if (session.roleOverrides[speaker]) return session.roleOverrides[speaker];
  if (speaker === MIC_SPEAKER) return "interviewer";
  const names = settings.interviewers.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return names.includes(speaker.trim().toLowerCase()) ? "interviewer" : "candidate";
}

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === btn.dataset.tab));
  }),
);
function showTab(name) {
  document.querySelector(`.tab[data-tab="${name}"]`).click();
}

// ---------- setup form ----------
const form = $("#setup-form");
function fillForm() {
  for (const [k, v] of Object.entries({ ...settings, ...setup })) {
    if (form.elements[k]) form.elements[k].value = v;
  }
}
function saveMsg(text, bad = false) {
  const m = $("#save-msg");
  m.hidden = !text;
  m.textContent = text;
  m.style.color = bad ? "var(--bad)" : "";
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const apiKey = data.apiKey.trim();
  // The Claude key is the only required field.
  if (!apiKey) {
    saveMsg("Add your Claude API key to continue.", true);
    form.elements.apiKey.focus();
    return;
  }
  if (data.source === "audio" && !data.deepgramKey.trim()) {
    saveMsg("Add a Deepgram key, or pick another transcript source.", true);
    form.elements.deepgramKey.focus();
    return;
  }
  if (apiKey !== settings.apiKey) {
    $("#save-btn").disabled = true;
    saveMsg("Checking key…");
    try {
      await validateApiKey(apiKey);
    } catch (err) {
      $("#save-btn").disabled = false;
      saveMsg(
        err instanceof Anthropic.AuthenticationError
          ? "That Claude API key was rejected. Check it and try again."
          : `Couldn't check the key: ${describeError(err)}`,
        true,
      );
      return;
    }
    $("#save-btn").disabled = false;
  }
  for (const k of Object.keys(EMPTY_SETUP)) setup[k] = data[k].trim();
  for (const k of ["apiKey", "model", "effort", "interviewers", "pauseSec", "source", "deepgramKey", "sttLanguage"]) settings[k] = data[k].trim();
  if (!settings.interviewers) settings.interviewers = "You";
  if (transcriber && transcriber.constructor !== transcriberClass()) stopAudio();
  await store.set("settings", settings);
  await store.set("setup", setup);
  saveMsg("Saved");
  setTimeout(() => saveMsg(""), 1500);
  renderAll();
  showTab("live");
});
$("#load-sample").addEventListener("click", () => {
  for (const [k, v] of Object.entries(SAMPLE)) form.elements[k].value = v;
});

function renderSourceHints() {
  const src = form.elements.source.value;
  form.querySelectorAll("[data-source]").forEach((n) => (n.hidden = n.dataset.source !== src));
}
form.elements.source.addEventListener("change", renderSourceHints);
if (!isFirebaseConfigured) {
  // Gemini Live runs through Firebase; without a project in config it can't be used.
  const opt = form.elements.source.querySelector('option[value="gemini"]');
  opt.disabled = true;
  opt.textContent += " (needs Firebase setup)";
}

// ---------- upload PDF / text into a setup field ----------
let uploadField = null;
form.querySelectorAll(".upload").forEach((btn) =>
  btn.addEventListener("click", () => {
    uploadField = btn.dataset.field;
    $("#file-input").value = "";
    $("#file-input").click();
  }),
);
$("#file-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  const field = uploadField;
  if (!file || !field) return;
  const note = form.querySelector(`.upload-note[data-for="${field}"]`);
  const btn = form.querySelector(`.upload[data-field="${field}"]`);
  note.hidden = false;
  note.className = "upload-note";
  note.textContent = `Reading ${file.name}…`;
  btn.disabled = true;
  try {
    // Use the key typed in the form even if it isn't saved yet (for scanned PDFs read by Claude).
    const opts = { ...settings, apiKey: form.elements.apiKey.value.trim() || settings.apiKey, model: form.elements.model.value };
    const { text, note: msg } = await fileToText(file, opts);
    if (!text) throw new Error(`No text found in ${file.name}.`);
    const area = form.elements[field];
    area.value = area.value.trim() ? `${area.value.trim()}\n\n${text}` : text;
    note.textContent = `${msg}. Review it, then Save.`;
  } catch (err) {
    note.className = "upload-note bad";
    note.textContent = describeError(err);
  } finally {
    btn.disabled = false;
  }
});

// ---------- captions from the Meet tab ----------
const STATUS_TEXT = {
  listening: ["ok", "Listening to Meet captions"],
  "captions-off": ["warn", "Turn on captions (CC) in Meet so the copilot can hear the call"],
  "no-meeting": ["", "Join a Google Meet call"],
};
let lastCaptionStatus = "no-meeting";
function setStatus(status) {
  lastCaptionStatus = status;
  if (settings && settings.source !== "captions") return;
  const [cls, text] = STATUS_TEXT[status] || ["", status];
  showStatus(cls, text);
}
function showStatus(level, text) {
  $("#status").className = `status ${level}`;
  $("#status-text").textContent = text;
}

let lastCaptionAt = 0;
let lastCandidateAt = 0;
let candidateWordsSinceSuggest = 0;

function addOrUpdateTurn({ id, speaker, text, at }) {
  const existing = session.turns.find((t) => t.id === id);
  const prevWords = existing ? existing.text.split(/\s+/).length : 0;
  if (existing) {
    existing.speaker = speaker;
    existing.text = text;
  } else {
    session.turns.push({ id, speaker, text, at: at || Date.now() });
  }
  lastCaptionAt = Date.now();
  if (roleOf(speaker) === "candidate") {
    lastCandidateAt = Date.now();
    candidateWordsSinceSuggest += Math.max(0, text.split(/\s+/).length - prevWords);
  }
  saveSession();
  renderTranscript();
}

if (hasChrome) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "caption" && settings?.source === "captions") addOrUpdateTurn(msg);
    if (msg?.type === "caption-status") setStatus(msg.status);
  });
  // Ask any open Meet tab for its caption status.
  chrome.tabs?.query({ url: "https://meet.google.com/*" }).then((tabs) => {
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: "caption-status-request" }).catch(() => {});
  });
}

// ---------- audio mode (tab + microphone -> Gemini Live or Deepgram) ----------
let transcriber = null;
const transcriberClass = () => (settings.source === "gemini" ? GeminiTranscriber : AudioTranscriber);

function renderSourceControls({ keepStatus = false } = {}) {
  const audio = settings.source !== "captions";
  $("#listen").hidden = !audio;
  $("#listen").textContent = transcriber?.running ? "Stop listening" : "Start listening";
  $("#listen").classList.toggle("primary", !transcriber?.running);
  if (!audio) {
    $("#allow-mic").hidden = true;
    setStatus(lastCaptionStatus);
  } else if (!transcriber?.running && !keepStatus) {
    const ready = settings.source === "gemini" || settings.deepgramKey;
    showStatus("", ready ? "Open the meeting tab, then Start listening" : "Add a Deepgram API key in Setup to use audio");
  }
}

async function startAudio() {
  if (settings.source === "audio" && !settings.deepgramKey) {
    showTab("setup");
    form.elements.deepgramKey.focus();
    return;
  }
  const Transcriber = transcriberClass();
  transcriber = new Transcriber({
    apiKey: settings.deepgramKey,
    language: settings.sttLanguage || "en",
    onTurn: (t) => addOrUpdateTurn(t),
    onStatus: ({ level, text, code }) => {
      showStatus(level, text);
      $("#allow-mic").hidden = code !== "mic-denied";
      if (code === "stopped") renderSourceControls();
      if (level === "error") renderSourceControls({ keepStatus: true });
    },
  });
  try {
    await transcriber.start();
    renderSourceControls();
  } catch {
    renderSourceControls({ keepStatus: true }); // status already shows the reason
  }
}

function stopAudio() {
  transcriber?.stop();
  transcriber = null;
  $("#allow-mic").hidden = true;
}

$("#listen").addEventListener("click", async () => {
  if (transcriber?.running) {
    stopAudio();
    renderSourceControls();
  } else {
    await startAudio();
  }
});
$("#allow-mic").addEventListener("click", () => {
  if (hasChrome) chrome.tabs.create({ url: chrome.runtime.getURL("permission.html") });
});

$("#manual").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("#manual-text").value.trim();
  if (!text) return;
  const role = $("#manual-role").value;
  const speaker = role === "interviewer" ? "Interviewer (typed)" : "Candidate (typed)";
  session.roleOverrides[speaker] = role;
  addOrUpdateTurn({ id: `manual-${Date.now()}`, speaker, text });
  $("#manual-text").value = "";
  if (role === "candidate") lastCaptionAt = 0; // typed answers are complete; allow an immediate suggestion
});

// ---------- suggestions ----------
let inFlight = false;
let queued = false;

async function runSuggest() {
  if (!settings.apiKey) {
    showError("Add your Anthropic API key in Setup.");
    return;
  }
  if (inFlight) {
    queued = true;
    return;
  }
  inFlight = true;
  candidateWordsSinceSuggest = 0;
  $("#suggestions").classList.add("loading");
  $("#suggest-now").disabled = true;
  $("#suggest-now").textContent = "Thinking…";
  showError("");
  try {
    const engine = new SuggestionEngine(settings);
    const turns = session.turns.map((t) => ({ ...t, role: roleOf(t.speaker) }));
    const result = await engine.suggest({
      setup,
      turns,
      usedQuestions: session.used,
      dismissedQuestions: session.dismissed,
      focus: $("#focus").value.trim(),
    });
    session.suggestions = result.suggestions || [];
    session.summary = result.answer_summary || "";
    for (const p of result.planned_status || []) session.plannedStatus[p.id] = p.status;
    const fresh = (result.signals || []).map((s) => ({ ...s, at: Date.now() }));
    session.signals = [...fresh, ...session.signals].slice(0, 6);
    saveSession();
    renderAll();
  } catch (err) {
    showError(describeError(err));
  } finally {
    inFlight = false;
    $("#suggestions").classList.remove("loading");
    $("#suggest-now").disabled = false;
    $("#suggest-now").textContent = "Suggest now";
    if (queued) {
      queued = false;
      runSuggest();
    }
  }
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Your API key was rejected. Check it in Setup.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key can't use that model.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the API. Waiting a moment and trying again usually works.";
  if (err instanceof Anthropic.BadRequestError) return `The API rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach api.anthropic.com. Check your connection.";
  if (err instanceof Anthropic.APIError) return `API error: ${err.message}`;
  return err?.message || String(err);
}

function showError(msg) {
  $("#error").hidden = !msg;
  $("#error").textContent = msg;
}

$("#suggest-now").addEventListener("click", () => runSuggest());

// ---------- scorecard ----------
async function runGrade() {
  if (!settings.apiKey) {
    showGradeError("Add your Anthropic API key in Setup.");
    return;
  }
  const turns = session.turns.map((t) => ({ ...t, role: roleOf(t.speaker) }));
  if (!turns.some((t) => t.role === "candidate")) {
    showGradeError("Nothing from the candidate yet to grade.");
    return;
  }
  $("#grade").disabled = true;
  $("#grade").textContent = "Grading…";
  $("#scorecard").classList.add("loading");
  showGradeError("");
  try {
    const result = await new SuggestionEngine(settings).grade({ setup, turns });
    session.scorecard = { ...result, gradedAt: Date.now(), turnCount: session.turns.length };
    saveSession();
    renderScorecard();
  } catch (err) {
    showGradeError(describeError(err));
  } finally {
    $("#grade").disabled = false;
    $("#scorecard").classList.remove("loading");
    renderScorecard();
  }
}
function showGradeError(msg) {
  $("#grade-error").hidden = !msg;
  $("#grade-error").textContent = msg;
}
$("#grade").addEventListener("click", () => runGrade());
$("#auto").addEventListener("change", async (e) => {
  settings.auto = e.target.checked;
  await store.set("settings", settings);
});

// Auto-suggest when the candidate has said something new and the call has gone quiet.
setInterval(() => {
  if (!settings?.auto || inFlight || !settings.apiKey) return;
  const pause = Number(settings.pauseSec) * 1000;
  const quiet = Date.now() - lastCaptionAt >= pause;
  if (quiet && lastCandidateAt && candidateWordsSinceSuggest >= 12) runSuggest();
}, 500);

// ---------- rendering ----------
const KIND_LABEL = {
  follow_up: "Follow-up",
  probe_deeper: "Go deeper",
  clarify: "Clarify",
  verify_profile: "Verify profile",
  planned_next: "Next planned",
};

function renderSuggestions() {
  const box = $("#suggestions");
  box.replaceChildren();
  $("#summary").hidden = !session.summary;
  $("#summary").textContent = session.summary ? `Heard: ${session.summary}` : "";
  if (!session.suggestions.length) {
    box.append(el("p", "empty", "Suggestions appear here when the candidate pauses after an answer. You can also press Suggest now."));
  }
  const tpl = $("#suggestion-tpl");
  session.suggestions.forEach((s, i) => {
    const node = tpl.content.firstElementChild.cloneNode(true);
    node.querySelector(".kind").textContent = KIND_LABEL[s.kind] || s.kind;
    node.querySelector(".planned-tag").textContent = s.planned_id ? `· ${s.planned_id}` : "";
    node.querySelector(".question").textContent = s.question;
    node.querySelector(".why").textContent = s.why;
    node.querySelector(".asked").onclick = () => {
      session.used.push(s.question);
      if (s.planned_id) session.plannedStatus[s.planned_id] = "asked";
      session.suggestions.splice(i, 1);
      saveSession();
      renderAll();
    };
    node.querySelector(".dismiss").onclick = () => {
      session.dismissed.push(s.question);
      session.suggestions.splice(i, 1);
      saveSession();
      renderSuggestions();
    };
    node.querySelector(".copy").onclick = async (e) => {
      await navigator.clipboard.writeText(s.question);
      e.target.textContent = "Copied";
      setTimeout(() => (e.target.textContent = "Copy"), 1000);
    };
    box.append(node);
  });

  const sig = $("#signals");
  sig.replaceChildren();
  for (const s of session.signals.slice(0, 4)) {
    const row = el("div", `signal ${s.kind}`);
    row.append(el("b", null, s.kind), document.createTextNode(` ${s.note}`));
    sig.append(row);
  }
}

const MARKS = { asked: "✓", covered: "✓", partial: "◐" };
function renderPlanned() {
  const list = $("#planned");
  list.replaceChildren();
  const qs = plannedQuestions(setup.questions);
  let section = null;
  let done = 0;
  for (const q of qs) {
    if (q.section !== section) {
      section = q.section;
      if (section) list.append(el("li", "sec", section));
    }
    const status = session.manualPlanned[q.id] ? "asked" : session.plannedStatus[q.id];
    if (status === "asked" || status === "covered") done++;
    const li = el("li", status || "");
    li.title = status ? `${status} — click to toggle` : "Click to mark as asked";
    li.append(el("span", "mark", MARKS[status] || "○"), el("span", "txt", `${q.id}. ${q.text}`));
    li.onclick = () => {
      if (status) {
        delete session.manualPlanned[q.id];
        delete session.plannedStatus[q.id];
      } else {
        session.manualPlanned[q.id] = true;
      }
      saveSession();
      renderPlanned();
    };
    list.append(li);
  }
  if (!qs.length) list.append(el("li", "sec", "No planned questions. Suggestions come from the conversation (add some in Setup if you like)"));
  $("#planned-count").textContent = qs.length ? `${done}/${qs.length}` : "";
}

function renderTranscript() {
  const box = $("#transcript");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.replaceChildren();
  if (!session.turns.length) {
    box.append(el("p", "empty", "Turn on captions (CC) in Meet, or use Start listening in audio mode. Click a speaker's name to switch them between interviewer and candidate."));
    return;
  }
  for (const t of session.turns) {
    const role = roleOf(t.speaker);
    const row = el("div", `turn ${role}`);
    const who = el("span", "who", t.speaker);
    who.title = `Counted as ${role}. Click to switch.`;
    who.onclick = () => {
      session.roleOverrides[t.speaker] = role === "interviewer" ? "candidate" : "interviewer";
      saveSession();
      renderTranscript();
    };
    row.append(who, el("span", "txt", t.text));
    box.append(row);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

const REC_LABEL = {
  strong_hire: "Strong hire",
  hire: "Hire",
  lean_hire: "Lean hire",
  lean_no_hire: "Lean no hire",
  no_hire: "No hire",
  not_enough_evidence: "Not enough evidence",
};

function renderScorecard() {
  const box = $("#scorecard");
  const sc = session.scorecard;
  box.replaceChildren();
  $("#grade").textContent = sc ? "Regrade" : "Grade candidate";
  if (!sc) {
    $("#scorecard-meta").textContent = "";
    box.append(el("p", "empty", "When you've heard enough, press Grade candidate for scores per skill, evidence and a hire recommendation."));
    return;
  }
  const newLines = session.turns.length - sc.turnCount;
  $("#scorecard-meta").textContent = newLines > 0 ? `${newLines} new line${newLines > 1 ? "s" : ""} since graded` : "";

  const verdict = el("div", "verdict");
  verdict.append(el("span", `rec ${sc.recommendation}`, REC_LABEL[sc.recommendation] || sc.recommendation));
  if (sc.overall_score) {
    const overall = el("span", "overall", String(sc.overall_score));
    overall.append(el("small", null, " / 5"));
    verdict.append(overall);
  }
  box.append(verdict, el("p", "sc-summary", sc.summary));

  const comps = el("div", "comps");
  for (const c of sc.competencies || []) {
    const band = c.score >= 4 ? "high" : c.score === 3 ? "mid" : c.score ? "low" : "";
    const row = el("div", `comp ${band}`);
    const head = el("div", "comp-head");
    head.append(el("span", null, c.name));
    if (c.score) {
      const pips = el("span", "pips");
      pips.title = `${c.score} / 5`;
      for (let i = 1; i <= 5; i++) pips.append(el("span", i <= c.score ? "pip on" : "pip"));
      head.append(pips);
    } else head.append(el("span", "na", "not assessed"));
    row.append(head, el("p", "ev", c.evidence));
    comps.append(row);
  }
  box.append(comps);

  for (const [key, title] of [["strengths", "Strengths"], ["concerns", "Concerns"], ["next_round_focus", "Probe in the next round"]]) {
    if (!sc[key]?.length) continue;
    const block = el("div", `sc-list ${key}`);
    const ul = el("ul");
    for (const item of sc[key]) ul.append(el("li", null, item));
    block.append(el("h3", null, title), ul);
    box.append(block);
  }
  box.append(el("p", "disclaimer", "AI-generated from the transcript. Use it to support your judgment, not replace it."));
}

function renderAll() {
  renderSourceControls();
  $("#auto").checked = !!settings.auto;
  renderSuggestions();
  renderPlanned();
  renderScorecard();
  renderTranscript();
}

// ---------- export / reset ----------
$("#export").addEventListener("click", () => {
  const lines = [`# Interview notes — ${new Date().toLocaleString()}`, ""];
  if (setup.role) lines.push(`**Role:** ${setup.role.split("\n")[0]}`, "");
  lines.push("## Planned questions");
  for (const q of plannedQuestions(setup.questions)) {
    const st = session.manualPlanned[q.id] ? "asked" : session.plannedStatus[q.id] || "not asked";
    lines.push(`- ${q.id} (${st}): ${q.text}`);
  }
  lines.push("", "## Suggested questions used");
  for (const q of session.used) lines.push(`- ${q}`);
  lines.push("", "## Signals");
  for (const s of session.signals) lines.push(`- **${s.kind}:** ${s.note}`);
  const sc = session.scorecard;
  if (sc) {
    lines.push("", "## Scorecard");
    lines.push(`**Recommendation:** ${REC_LABEL[sc.recommendation] || sc.recommendation}` + (sc.overall_score ? ` (${sc.overall_score}/5)` : ""), "", sc.summary, "");
    for (const c of sc.competencies || []) lines.push(`- **${c.name}:** ${c.score ? `${c.score}/5` : "not assessed"}. ${c.evidence}`);
    for (const [key, title] of [["strengths", "Strengths"], ["concerns", "Concerns"], ["next_round_focus", "Probe in the next round"]]) {
      if (sc[key]?.length) lines.push("", `**${title}:**`, ...sc[key].map((x) => `- ${x}`));
    }
  }
  lines.push("", "## Transcript");
  for (const t of session.turns) lines.push(`**${t.speaker}** (${roleOf(t.speaker)}): ${t.text}`, "");
  const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = `interview-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});

$("#reset").addEventListener("click", async () => {
  if (!confirm("Clear the transcript and suggestions and start a new interview? Your setup is kept.")) return;
  session = emptySession();
  candidateWordsSinceSuggest = 0;
  lastCandidateAt = 0;
  await store.set("session", session);
  renderAll();
});

// ---------- init ----------
(async () => {
  settings = { ...DEFAULT_SETTINGS, ...(await store.get("settings", {})) };
  if (!isFirebaseConfigured && settings.source === "gemini") settings.source = DEFAULT_SETTINGS.source;
  setup = { ...EMPTY_SETUP, ...(await store.get("setup", {})) };
  session = { ...emptySession(), ...(await store.get("session", {})) };
  fillForm();
  renderSourceHints();
  renderAll();
  if (!settings.apiKey) showTab("setup");
  startAuthGate();
})();

// ---------- sign-in gate ----------
let appShown = false;
function showApp(user) {
  $("#nav").hidden = false;
  $("#account").hidden = !user;
  $("#account-email").textContent = user?.email || "";
  $("#login").classList.remove("active");
  if (!appShown) showTab(settings.apiKey ? "live" : "setup");
  appShown = true;
}
function showLogin(message) {
  stopAudio();
  appShown = false;
  $("#nav").hidden = true;
  $("#account").hidden = true;
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "login"));
  $("#login-error").hidden = !message;
  $("#login-error").textContent = message || "";
}

function startAuthGate() {
  if (!(typeof chrome !== "undefined" && chrome.identity)) {
    // Opened as a plain web page (dev preview): there is no extension sign-in here.
    console.info("Dev preview: sign-in is skipped outside the extension.");
    showApp(null);
    return;
  }
  if (!isSignInConfigured()) {
    // No Firebase project or OAuth client in config: the extension runs without sign-in.
    showApp(null);
    return;
  }
  showLogin("");
  watchUser(async (user) => {
    if (user && isAllowed(user)) showApp(user);
    else {
      if (user) {
        await signOut();
        showLogin(`${user.email} isn't allowed to use Interview Copilot.`);
      } else if (appShown) showLogin("");
    }
  });
}

$("#sign-in").addEventListener("click", async () => {
  $("#sign-in").disabled = true;
  $("#login-error").hidden = true;
  try {
    const user = await signInWithGoogle();
    showApp(user);
  } catch (err) {
    const cancelled = /did not approve|canceled|cancelled|closed/i.test(err?.message || "");
    showLogin(cancelled ? "" : err?.message || String(err));
  } finally {
    $("#sign-in").disabled = false;
  }
});
$("#sign-out").addEventListener("click", () => signOut());
