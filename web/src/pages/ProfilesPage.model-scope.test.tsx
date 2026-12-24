// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import ProfilesPage from "./ProfilesPage";

const header = vi.hoisted(() => ({ setEnd: vi.fn() }));
vi.mock("@/contexts/usePageHeader", () => ({ usePageHeader: () => header }));
vi.mock("@/contexts/useProfileScope", () => ({ useProfileScope: () => ({ setProfile: vi.fn() }) }));

let root: Root;
let container: HTMLDivElement;
let requests: string[];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function click(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

beforeEach(() => {
  requests = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  header.setEnd.mockImplementation((_node: ReactNode) => undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requests.push(url);
    if (url === "/api/profiles") {
      return new Response(JSON.stringify({ profiles: [{ name: "worker", path: "/profiles/worker", is_default: false, model: "m", provider: "p", has_env: false, skill_count: 0 }], unfinished_deletes: [] }));
    }
    if (url === "/api/profiles/active") return new Response(JSON.stringify({ active: "default", current: "default" }));
    if (url.startsWith("/api/model/options")) return new Response(JSON.stringify({ providers: [] }));
    return new Response(JSON.stringify({}));
  }));
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

it("loads the model catalog of the profile being edited", async () => {
  await act(async () => { root.render(<MemoryRouter><ProfilesPage /></MemoryRouter>); });
  await click(document.querySelector('[aria-label="Actions"]')!);
  const edit = Array.from(document.querySelectorAll('[role="menuitem"], button'))
    .find(el => el.textContent?.includes("Change model"));
  await click(edit!);

  expect(requests.filter(url => url.startsWith("/api/model/options")))
    .toEqual(["/api/model/options?profile=worker&include_unconfigured=1"]);
});
