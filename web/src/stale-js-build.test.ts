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

test("a stale compiled .js never shadows the TypeScript source beside it", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-web-stale-js-"));
  fixtures.push(root);
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  writeFileSync(path.join(root, "index.html"), '<script type="module" src="/main.ts"></script>');
  writeFileSync(path.join(root, "main.ts"), 'import { current } from "./shared";\nconsole.log(current);');
  writeFileSync(path.join(root, "shared.ts"), 'export { current } from "./named.js";');
  writeFileSync(path.join(root, "shared.js"), 'export const old = "stale";');
  writeFileSync(path.join(root, "named.ts"), 'export const current = "from-source";');
  writeFileSync(path.join(root, "named.js"), 'export const old = "stale";');

  const result = await build({
    ...dashboardConfig,
    root,
    configFile: false,
    publicDir: false,
    logLevel: "silent",
    build: { ...dashboardConfig.build, write: false, minify: false },
  });

  expect(result).toMatchObject({
    output: expect.arrayContaining([
      expect.objectContaining({ type: "chunk", code: expect.stringContaining("from-source") }),
    ]),
  });
});
