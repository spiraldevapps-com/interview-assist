// Regenerates the README screenshots in docs/screenshots/ with headless Chrome.
//   npm run screenshots
// Serves dist/ locally, loads the fictional interview from scripts/demo-data.mjs into the side panel,
// and answers Claude API calls with canned replies, so no API key or network is needed.
// Set CHROME=/path/to/chrome if Chrome isn't in the default macOS location.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { setup, session, suggestionReply, scorecardReply } from "./demo-data.mjs";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = "docs/screenshots";
const WIDTH = 400; // about the width of Chrome's side panel
const HEIGHT = 860;

// ---------- serve dist/ ----------
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = join("dist", decodeURIComponent(new URL(req.url, "http://x").pathname));
  try {
    const body = readFileSync(path);
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const pageUrl = `http://127.0.0.1:${server.address().port}/sidepanel.html`;

// ---------- start Chrome and connect over the DevTools protocol ----------
const profile = mkdtempSync(join(tmpdir(), "copilot-shots-"));
const chrome = spawn(CHROME, [
  "--headless=new",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--hide-scrollbars",
  "about:blank",
]);
const wsBrowser = await new Promise((resolve, reject) => {
  let err = "";
  chrome.stderr.on("data", (d) => {
    err += d;
    const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]);
  });
  chrome.on("exit", () => reject(new Error(`Chrome exited:\n${err}`)));
});
const port = new URL(wsBrowser).port;
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));

let nextId = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener("message", (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method) listeners.forEach((l) => l(msg));
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) => new Promise((r) => listeners.push((m) => m.method === method && r(m.params)));
const evaluate = async (expression) => {
  // A block, so each snippet's consts stay local to it.
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `{${expression}}`, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
};
const waitFor = async (expression, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await evaluate(expression)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${expression}`);
};
// The panel isn't attached to a Meet tab here, so show the status it has during a captioned call.
const STATUS = `document.querySelector("#status").className = "status ok";
  document.querySelector("#status-text").textContent = "Listening to Meet captions"; true`;
/** Screenshot of the viewport, or of one element. The panel scrolls internally, so scroll it into view first. */
const shoot = async (name, selector) => {
  await evaluate(STATUS);
  await new Promise((r) => setTimeout(r, 250));
  const params = { format: "png" };
  if (selector) {
    const r = await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: b.x, y: b.y + scrollY, width: b.width, height: b.height }; })()`);
    params.clip = { ...r, scale: 1 };
  }
  const { data } = await send("Page.captureScreenshot", params);
  writeFileSync(join(OUT, name), Buffer.from(data, "base64"));
  console.log(`wrote ${OUT}/${name}`);
};

// ---------- stage the demo ----------
const settings = {
  apiKey: "sk-ant-demo-not-a-real-key",
  model: "claude-opus-5-5",
  effort: "low",
  interviewers: "You",
  pauseSec: "3",
  auto: true,
  source: "captions",
  deepgramKey: "",
  sttLanguage: "en",
};
const message = (result) => ({
  id: "msg_demo",
  type: "message",
  role: "assistant",
  model: settings.model,
  content: [{ type: "text", text: JSON.stringify(result) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 2400, output_tokens: 600 },
});
const pageScript = `
  localStorage.setItem("settings", ${JSON.stringify(JSON.stringify(settings))});
  localStorage.setItem("setup", ${JSON.stringify(JSON.stringify(setup))});
  localStorage.setItem("session", ${JSON.stringify(JSON.stringify(session))});
  window.__requests = [];
  const realFetch = window.fetch;
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.startsWith("https://api.anthropic.com/")) return realFetch(input, init);
    const body = JSON.parse(init.body);
    window.__requests.push(body);
    const grading = !!body.output_config?.format?.schema?.properties?.recommendation;
    const reply = grading ? ${JSON.stringify(message(scorecardReply))} : ${JSON.stringify(message(suggestionReply))};
    await new Promise((r) => setTimeout(r, 200));
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json", "request-id": "req_demo" } });
  };`;

mkdirSync(OUT, { recursive: true });
try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: pageScript });
  const loaded = once("Page.loadEventFired");
  await send("Page.navigate", { url: pageUrl });
  await loaded;
  await waitFor(`document.querySelectorAll(".turn").length > 0`);

  // 1. Live suggestions and signals
  await evaluate(`document.querySelector("#suggest-now").click(); true`);
  await waitFor(`document.querySelectorAll(".suggestion").length === 3 && !document.querySelector("#suggest-now").disabled`);
  await shoot("live-suggestions.png");

  // 2. Planned questions and the transcript, from the resume-claim follow-up on
  await evaluate(`const p = document.querySelector("#live");
    const top = (sel) => document.querySelector(sel).getBoundingClientRect().top;
    p.scrollTop += top("#planned") - top("#live") - 40;
    const t = document.querySelector("#transcript");
    t.scrollTop += t.querySelectorAll(".turn")[5].getBoundingClientRect().top - t.getBoundingClientRect().top; true`);
  await shoot("transcript.png");

  // 3. Scorecard
  await evaluate(`document.querySelector("#grade").click(); true`);
  await waitFor(`!!document.querySelector(".verdict") && !document.querySelector("#grade").disabled`);
  await evaluate(`const s = document.querySelector("#scorecard").closest("section"); s.id = "scorecard-section";
    const p = document.querySelector("#live"); p.scrollTop += s.getBoundingClientRect().top - p.getBoundingClientRect().top; true`);
  await shoot("scorecard.png", "#scorecard-section");

  // 4. Setup
  await evaluate(`document.querySelector('.tab[data-tab="setup"]').click(); document.querySelector("#setup").scrollTop = 0; true`);
  await shoot("setup.png");

  // Check what the panel sent to Claude.
  const reqs = await evaluate(`window.__requests`);
  const [suggest, grade] = reqs;
  const checks = {
    "two Claude calls (suggest, grade)": reqs.length === 2,
    "grade asks for the scorecard schema": !!grade?.output_config?.format?.schema?.properties?.competencies,
    "grade uses at least medium effort": grade?.output_config?.effort === "medium",
    "grade reuses the cached system prompt": grade?.system?.[0]?.text === suggest?.system?.[0]?.text && !!grade?.system?.[0]?.cache_control,
    "grade sends the whole transcript": session.turns.every((t) => grade?.messages?.[0]?.content.includes(t.text)),
  };
  for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (Object.values(checks).includes(false)) process.exitCode = 1;
} finally {
  ws.close();
  chrome.kill();
  server.close();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(profile, { recursive: true, force: true });
}
