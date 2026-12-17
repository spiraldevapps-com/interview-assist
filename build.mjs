// Bundles src/ into dist/ and copies static assets. Load dist/ as an unpacked extension.
//   node build.mjs           one-off production build (minified)
//   node build.mjs --watch   rebuild on change
//   node build.mjs --serve   rebuild on change and serve dist/ at http://localhost:5317
//                            (open /sidepanel.html to preview the panel outside Chrome's extension UI)
import * as esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, watch as fsWatch } from "node:fs";

// Your own settings live in config.local.js (git-ignored); the public template is config.example.js.
const configFile = existsSync("config.local.js") ? "./config.local.js" : "./config.example.js";
console.log(`Using ${configFile.slice(2)}`);
const { manifestKey } = await import(configFile);

const serve = process.argv.includes("--serve");
const watch = serve || process.argv.includes("--watch");
const port = Number(process.env.PORT) || 5317;

const copyStatic = () => {
  cpSync("static", "dist", { recursive: true });
  if (manifestKey) {
    const manifest = JSON.parse(readFileSync("static/manifest.json", "utf8"));
    writeFileSync("dist/manifest.json", JSON.stringify({ ...manifest, key: manifestKey }, null, 2));
  }
  // pdf.js is loaded at runtime when a PDF is uploaded, so it is copied rather than bundled.
  mkdirSync("dist/vendor", { recursive: true });
  for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"]) cpSync(`node_modules/pdfjs-dist/build/${f}`, `dist/vendor/${f}`);
};
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
copyStatic();

const options = {
  entryPoints: {
    sidepanel: "src/sidepanel.js",
    content: "src/content.js",
    background: "src/background.js",
  },
  bundle: true,
  outdir: "dist",
  format: "iife",
  target: "chrome120",
  minify: !watch,
  sourcemap: watch,
  logLevel: "info",
  alias: { "app-config": configFile },
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  fsWatch("static", { recursive: true }, () => copyStatic());
  if (serve) {
    const { port: p } = await ctx.serve({ servedir: "dist", port, host: "localhost" });
    console.log(`Dev server: http://localhost:${p}/sidepanel.html`);
  }
} else {
  await esbuild.build(options);
}
