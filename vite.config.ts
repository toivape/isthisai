import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import type { Plugin } from "vite";

// Files the bundler itself never reads; the copy happens in closeBundle, so
// they must be registered with the watcher explicitly or dev mode goes stale.
const NON_BUNDLED_FILES = [
  resolve("manifest.json"),
  resolve("src/assets/sample.png"),
  ...readdirSync("src/assets/icons").map((file) => resolve("src/assets/icons", file)),
  ...readdirSync("_locales").flatMap((localeDir) =>
    readdirSync(join("_locales", localeDir)).map((file) => resolve("_locales", localeDir, file)),
  ),
];

function copyExtensionFiles(): Plugin {
  return {
    name: "copy-extension-files",
    buildStart() {
      for (const file of NON_BUNDLED_FILES) {
        this.addWatchFile(file);
      }
    },
    closeBundle() {
      mkdirSync("dist/_locales", { recursive: true });
      cpSync("manifest.json", "dist/manifest.json");
      cpSync("_locales", "dist/_locales", { recursive: true });
      // c2pa-wasm: the wasm is not bundled (Vite would inline it as a data URL
      // or asset import); the worker loads it from the extension bundle via
      // chrome.runtime.getURL("c2pa.wasm") (PLAN §2 loader recipe).
      cpSync("node_modules/@contentauth/c2pa-wasm/pkg/c2pa_bg.wasm", "dist/c2pa.wasm");
      // The test-key sample is fetched by the worker at runtime; importing it
      // would let Vite inline a 1x1 PNG as a data URL, which is not what the
      // upload path wants (issue #10).
      cpSync("src/assets/sample.png", "dist/sample.png");
      cpSync("src/assets/icons", "dist/icons", { recursive: true });
    },
  };
}

// The content script is built separately (vite.content.config.ts) because
// chrome.scripting.executeScript injects plain files, not ES modules.
export default defineConfig({
  publicDir: false,
  plugins: [copyExtensionFiles()],
  build: {
    target: "esnext",
    rollupOptions: {
      input: {
        background: "src/background/index.ts",
        options: "src/options/options.html",
        confirm: "src/confirm/confirm.html",
      },
      output: {
        // manifest.json points at a fixed filename; the HTML entries can
        // keep hashed assets because the built HTML references them.
        entryFileNames: (chunk) =>
          chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js",
      },
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "test/live/**"],
  },
});
