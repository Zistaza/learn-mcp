import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const STEP_ROOT = path.resolve(import.meta.dirname, "..");
const WIDGETS_SRC_DIR = path.join(STEP_ROOT, "widgets");
const WIDGETS_OUT_DIR = path.join(STEP_ROOT, "src", "widgets", "generated");

const WIDGETS = [
  { name: "orders-table", entryDir: path.join(WIDGETS_SRC_DIR, "orders-table") },
  { name: "sales-chart", entryDir: path.join(WIDGETS_SRC_DIR, "sales-chart") },
  { name: "order-form", entryDir: path.join(WIDGETS_SRC_DIR, "order-form") },
];

async function main() {
  fs.rmSync(WIDGETS_OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(WIDGETS_OUT_DIR, { recursive: true });

  for (const widget of WIDGETS) {
    const tempOut = path.join(WIDGETS_OUT_DIR, `.tmp-${widget.name}`);
    fs.rmSync(tempOut, { recursive: true, force: true });

    await build({
      root: widget.entryDir,
      plugins: [react(), viteSingleFile()],
      logLevel: "warn",
      build: {
        outDir: tempOut,
        emptyOutDir: true,
        target: "es2022",
        assetsInlineLimit: 100_000_000,
        cssCodeSplit: false,
        rollupOptions: {
          input: path.join(widget.entryDir, "index.html"),
        },
      },
    });

    const builtHtmlPath = path.join(tempOut, "index.html");
    const targetHtmlPath = path.join(WIDGETS_OUT_DIR, `${widget.name}.html`);
    const html = fs.readFileSync(builtHtmlPath, "utf8");
    fs.writeFileSync(targetHtmlPath, html, "utf8");
    fs.rmSync(tempOut, { recursive: true, force: true });

    const kb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
    console.log(`Built widget ${widget.name}.html (${kb} KB)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
