// Runs inside meet.google.com. Reads Meet's live captions (the "CC" button must be on)
// and forwards them to the side panel as { id, speaker, text } updates.
//
// Meet's class names are obfuscated and change often, so this avoids them. It finds the
// captions region by its ARIA label, then treats each child block as one caption entry
// whose first line is the speaker's name and the rest is what they said.

const POLL_MS = 600;
const CAPTION_LABELS = [
  "captions", "subtitles", "untertitel", "sous-titres", "subtítulos", "legendas", "sottotitoli", "字幕", "자막",
];
const IGNORE_LINES = new Set(["arrow_downward", "Jump to bottom", "more_vert", "keyboard_arrow_down"]);

let nextId = 1;
const entryIds = new WeakMap(); // DOM node -> stable id
const lastSent = new Map(); // id -> "speaker\u0000text"
let lastStatus = null;

function findCaptionRegion() {
  const regions = document.querySelectorAll('[role="region"][aria-label]');
  for (const el of regions) {
    const label = el.getAttribute("aria-label").toLowerCase();
    if (CAPTION_LABELS.some((l) => label.includes(l))) return el;
  }
  // Older Meet builds: captions live in a container with this class.
  return document.querySelector(".a4cQT");
}

function textLines(el) {
  return (el.innerText || "")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !IGNORE_LINES.has(s));
}

// Each caption entry shows the speaker's avatar. The entry is the smallest ancestor of the
// avatar that holds both the name and the text. Without avatars, walk down through wrapper
// divs until the children with text are the entries.
function findEntries(region) {
  const entries = new Set();
  for (const img of region.querySelectorAll("img")) {
    for (let n = img.parentElement; n && n !== region; n = n.parentElement) {
      if (textLines(n).length >= 2) {
        entries.add(n);
        break;
      }
    }
  }
  if (entries.size) return [...entries];
  let node = region;
  for (let i = 0; i < 6; i++) {
    const kids = [...node.children].filter((c) => textLines(c).length >= 2);
    if (kids.length !== 1) return kids;
    node = kids[0];
  }
  return [node];
}

function parseEntry(el) {
  const lines = textLines(el);
  if (lines.length < 2) return null;
  const speaker = lines[0];
  // A speaker name is short; if the first line is long this isn't a caption entry.
  if (speaker.length > 60) return null;
  return { speaker, text: lines.slice(1).join(" ") };
}

function send(msg) {
  try {
    chrome.runtime.sendMessage(msg).catch(() => {}); // side panel may be closed
  } catch {
    // Extension was reloaded; this content script is orphaned.
    clearInterval(timer);
  }
}

function setStatus(status) {
  if (status === lastStatus) return;
  lastStatus = status;
  send({ type: "caption-status", status });
}

function poll() {
  const region = findCaptionRegion();
  if (!region) {
    // Meeting URLs look like /abc-defg-hij
    setStatus(/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/.test(location.pathname) ? "captions-off" : "no-meeting");
    return;
  }
  setStatus("listening");
  for (const el of findEntries(region)) {
    const entry = parseEntry(el);
    if (!entry) continue;
    let id = entryIds.get(el);
    if (!id) {
      id = `${Date.now()}-${nextId++}`;
      entryIds.set(el, id);
    }
    const key = `${entry.speaker}\u0000${entry.text}`;
    if (lastSent.get(id) === key) continue;
    lastSent.set(id, key);
    send({ type: "caption", id, speaker: entry.speaker, text: entry.text, at: Date.now() });
  }
}

// The side panel asks for status when it opens.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "caption-status-request") {
    lastStatus = null;
    poll();
  }
});

const timer = setInterval(poll, POLL_MS);
