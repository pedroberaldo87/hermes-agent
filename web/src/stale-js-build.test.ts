import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { build } from "vite";
import dashboardConfig from "../vite.config";

const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

async function bundle(files: Record<string, string>): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-web-stale-js-"));
  fixtures.push(root);
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(root, "index.html"), '<script type="module" src="/main.ts"></script>');
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(root, name), content);
  }

  const result = await build({
    ...dashboardConfig,
    root,
    configFile: false,
    publicDir: false,
    logLevel: "silent",
    build: { ...dashboardConfig.build, write: false, minify: false },
  });

  const { output } = result as { output: { type: string; code?: string }[] };
  return output.map((item) => (item.type === "chunk" ? item.code : "")).join("\n");
}

test("a stale compiled .js never shadows the TypeScript source beside it", async () => {
  const code = await bundle({
    "main.ts": 'import { current } from "./shared";\nconsole.log(current);',
    "shared.ts": 'export { current } from "./named.js";',
    "shared.js": 'export const old = "stale";',
    "named.ts": 'export const current = "from-source";',
    "named.js": 'export const old = "stale";',
  });

  expect(code).toContain("from-source");
});

test("a glob that matches a stale compiled .js loads the .tsx source beside it", async () => {
  const code = await bundle({
    "main.ts": 'console.log(import.meta.glob("./plugin.{js,tsx}", { eager: true }));',
    "plugin.tsx": 'export default "from-tsx-source";',
    "plugin.js": 'export default "leftover-output";',
  });

  expect(code).toContain("from-tsx-source");
  expect(code).not.toContain("leftover-output");
});
