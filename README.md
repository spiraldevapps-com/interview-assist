# Interview Copilot

A Chrome extension that listens to a Google Meet interview, suggests in real time the best
next questions for the interviewer to ask, and grades the candidate when you're done.
Suggestions and grades come from Claude, based on:

1. what you give it beforehand: the role, the candidate's profile, your planned questions and notes
2. what the candidate is saying, heard in one of three ways:
   - **Meet captions** (free, Google Meet only)
   - **Meeting audio, Gemini Live** (any meeting in a Chrome tab: Meet, Zoom, Teams, …): records the
     meeting tab and your microphone and transcribes them with Gemini Live through Firebase
   - **Meeting audio, Deepgram**: the same, transcribed by Deepgram (needs a Deepgram key)

Only the Claude API key is required. Firebase (Google sign-in, Gemini Live) is optional: without it
the extension runs with no sign-in, using Meet captions or Deepgram. Everything else in Setup is optional, and the job
description, resume and planned questions can be uploaded as PDFs.

## Screenshots

From a fictional interview for a senior payments engineer (the sample interview in Setup).

<table>
  <tr>
    <td width="50%" valign="top">
      <b>Follow-up questions, live.</b> After each answer, Claude suggests what to ask next and why:
      here, probing the idempotency answer, checking a resume claim the candidate couldn't back
      up, and the next planned question. Signals flag strengths, vague answers and inconsistencies.
      <br><br><img src="docs/screenshots/live-suggestions.png" alt="Suggested follow-up questions with reasons, and signals from the latest answer">
    </td>
    <td width="50%" valign="top">
      <b>Grading the candidate.</b> Grade candidate scores each job-relevant skill from 1 to 5 with
      the evidence behind it, gives a hire recommendation, and lists what the next round should probe.
      <br><br><img src="docs/screenshots/scorecard.png" alt="Scorecard with a Lean hire recommendation, per-skill scores with evidence, strengths, concerns and next-round focus">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Planned questions and transcript.</b> Planned questions tick themselves off as they're
      covered. The transcript shows the vague answer that led to the "40%" follow-up.
      <br><br><img src="docs/screenshots/transcript.png" alt="Planned questions checklist with three covered, and the live transcript">
    </td>
    <td width="50%" valign="top">
      <b>Setup.</b> Only the Claude API key is required. The job description, resume and planned
      questions can be pasted or uploaded as PDFs.
      <br><br><img src="docs/screenshots/setup.png" alt="Setup tab with the API key, model, job description, candidate profile and planned questions">
    </td>
  </tr>
</table>

## What it does

- **Ask next**: 1–3 suggested questions after each answer: follow-ups on vague answers or
  unbacked claims, checks against the resume, or the next planned question, reworded to fit
  the conversation. Each comes with a one-line reason.
- **Signals**: strengths, vague spots, concerns and inconsistencies in the latest answer.
- **Planned questions**: a checklist that ticks itself off as questions are asked or answered.
- **Scorecard**: press **Grade candidate** for a 1–5 score per job-relevant skill with the evidence
  behind it, strengths, concerns, a hire recommendation and what the next round should probe.
  Press **Regrade** as the interview goes on. It's an aid for the interviewer, not a decision:
  Claude is told to grade only job-relevant evidence and ignore protected characteristics.
- **Transcript**: live, saved in the browser; click a speaker's name to switch them between
  interviewer and candidate. **Export** downloads a Markdown write-up, including the scorecard.

## Build and install

Requires Node.js 18+.

```bash
npm install
npm run build
```

To use your own Firebase project, sign-in list or a fixed extension ID, first copy the template
and fill it in (see *Set up Firebase* below). `config.local.js` is git-ignored, so your values
stay out of the repo; without it the build uses the blank `config.example.js`.

```bash
cp config.example.js config.local.js
```

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → choose the `dist/` folder.
3. Pin the extension and click its icon to open the side panel.
4. If you set up sign-in, sign in with Google.
5. In **Setup**, paste your Claude API key (platform.claude.com → Settings → API keys) and Save. The key is
   checked when you save. Optionally add the role, the candidate profile and planned questions:
   type or paste them, or click **Upload PDF**. Text PDFs are read in the browser; scanned PDFs
   are read by Claude.

## Use it in an interview

### Option A: Meet captions

1. Join the Google Meet call and turn on captions (**CC**).
2. Open the side panel. The status line turns green: "Listening to Meet captions".
3. With **Auto** on, suggestions refresh when the candidate pauses after speaking (default 3 s).
   **Suggest now** refreshes on demand; the focus box steers it ("probe system design").
4. Click **Asked** on a question you use so it isn't suggested again; **Dismiss** the ones you don't want.

Meet labels your own captions "You". Add any co-interviewers' names in Setup; everyone else
counts as the candidate.

### Option B: Meeting audio (any web meeting app)

1. In **Setup → How to hear the call**, choose **Gemini Live** (no extra key) or **Deepgram**
   (paste a Deepgram key from console.deepgram.com).
2. Join the meeting in a Chrome tab. With that tab in front, click the extension icon to open
   the panel, then **Start listening**.
   - If Chrome shows a share picker instead, pick the meeting tab and leave **Also share tab audio** on.
   - The first time, Chrome asks for the microphone. If the panel says it can't hear your mic,
     click **Allow mic**, allow it in the tab that opens, then start again.
3. Your mic and the call are recorded separately, so your speech is always the interviewer and
   the call side is the candidate. With Deepgram, a co-interviewer on the call shows up as
   "Call speaker 2" etc.; click their name once to mark them as an interviewer. Gemini Live
   labels everyone on the call "Call audio", so it can't separate a co-interviewer.
4. **Use headphones.** With speakers, your mic also picks up the candidate, and their words can
   show up twice.
5. Keep the side panel open while listening: closing it stops the recording.

## Set up Firebase (optional, one time)

Needed only for Google sign-in and Gemini Live. All values go in `config.local.js`.

### Fix the extension ID

Google sign-in needs a redirect URI with the extension's ID, so give the extension a fixed ID:

```bash
openssl genrsa -out extension-key.pem 2048
openssl rsa -in extension-key.pem -pubout -outform DER | openssl base64 -A
```

Put the printed string in `manifestKey` in `config.local.js`, then `npm run build` and load
`dist/`. The ID Chrome shows on `chrome://extensions` is `<extension-id>` below. Keep
`extension-key.pem` private (`*.pem` is git-ignored).

### Firebase project

Firebase console → **Project settings → Your apps** → add a Web app and copy its config into
`firebaseConfig` in `config.local.js`.

### Google sign-in

1. Firebase console → **Authentication → Sign-in method** → enable **Google**.
2. Firebase console → **Authentication → Settings → Authorized domains** → add
   `chrome-extension://<extension-id>`.
3. Google Cloud console (same project) → **APIs & Services → Credentials** → open the OAuth client
   **Web client (auto created by Google Service)** → under **Authorized redirect URIs** add
   `https://<extension-id>.chromiumapp.org/` → Save. Copy its **Client ID**.
4. In `config.local.js`:
   - set `googleOAuthClientId` to that Client ID
   - list who may use the extension in `access.allowedEmails` and/or `access.allowedDomains`
     (both empty = any Google account)
5. `npm run build`, then reload the extension.

### Gemini Live speech-to-text

1. Firebase console → **AI Logic** → **Get started** → choose the **Gemini Developer API**.
2. That's it: the extension uses the model `gemini-3.8-live` (set in `src/firebase.js`).

## Notes

- **Access control** is checked in the extension after sign-in. It keeps out people who aren't on
  the list, but it isn't a hard security boundary: the Firebase web key ships inside the extension.
  To stop others from using your Gemini quota with that key, turn on **Firebase App Check** for AI
  Logic, or restrict the API key in Google Cloud console.
- **Gemini Live cost**: the model is told to stay silent, but the Live API may still generate
  replies we ignore, and you pay for audio input on two sessions while listening.

- **Speed vs. quality**: default is Claude Opus 5.5 at low effort. For faster suggestions pick
  Sonnet 5.5 or Haiku 5.5 in Setup.
- **Cost**: each suggestion is one API call. The setup text is prompt-cached, so repeated calls
  mostly pay for the transcript.
- **Desktop meeting apps** (the Zoom or Teams desktop app rather than a browser tab) can't be
  heard; join from the browser instead, or type lines into the box under the transcript.
- **Caption reading** relies on Meet's page structure (the "Captions" region). If Google changes
  it and the status stays amber with captions on, `src/content.js` is where to adjust.
- **Privacy**: keys and transcript stay in `chrome.storage.local`. The transcript and setup go only
  to api.anthropic.com; in audio mode, meeting audio goes only to api.deepgram.com. Tell candidates the interview is being transcribed, as your local law requires.

## Layout

```
static/        manifest, side panel HTML/CSS, icon (copied into dist/)
src/content.js     reads Meet captions, sends them to the side panel
src/audio.js       audio mode: tab + mic capture, streams 2-channel PCM to Deepgram
src/gemini-live.js Gemini Live transcription (one Live session per side)
src/firebase.js    Firebase app, Google sign-in + allowed list, Gemini Live model
config.example.js  template for your settings: Firebase, OAuth client, allowed list, extension key
config.local.js    your own copy (git-ignored), used by the build when present
src/pdf.js         PDF/text upload → text (pdf.js locally, Claude for scans)
static/pcm-worklet.js   converts audio to 16-bit PCM in an AudioWorklet
static/permission.html  one-time microphone permission page
src/sidepanel.js   UI, transcript, auto-suggest timing
src/engine.js      prompt + Claude API call (structured JSON output)
src/sample.js      sample interview for "Load sample interview"
scripts/screenshots.mjs  regenerates docs/screenshots/ (npm run screenshots; needs Chrome, no API key)
scripts/demo-data.mjs    the fictional interview and canned Claude replies used for the screenshots
```
