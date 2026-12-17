// Side panels can't always show Chrome's permission prompt, so the panel opens this tab to ask once.
const msg = document.getElementById("msg");
navigator.mediaDevices
  .getUserMedia({ audio: true })
  .then((s) => {
    s.getTracks().forEach((t) => t.stop());
    msg.className = "ok";
    msg.textContent = "Microphone allowed. You can close this tab and press Start listening again.";
    setTimeout(() => window.close(), 2500);
  })
  .catch(() => {
    msg.className = "bad";
    msg.textContent = "Microphone access was blocked. Click the icon at the right of the address bar to allow it, then reload this page.";
  });
