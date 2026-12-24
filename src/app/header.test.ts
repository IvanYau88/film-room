import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SignedIn } from "@/auth/viewer";

const signedIn = vi.hoisted(() => ({ current: null as SignedIn | null }));
vi.mock("@/auth/server", () => ({ getSignedIn: async () => signedIn.current }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ refresh() {} }) }));

const { Header } = await import("./header");

async function render(state: SignedIn | null): Promise<string> {
  signedIn.current = state;
  return renderToStaticMarkup(await Header());
}

/** The button that opens the account menu; what is in the menu is not on the page until then (browser tests open it). */
const menuButton = (html: string) => html.match(/<button [^>]*aria-label="Account menu, ([^"]*)"[^>]*>/);

const account = { id: "a1", username: "sam", role: null, playerId: null, admin: false, sessionVersion: 1 };
const coach: SignedIn = {
  account: { ...account, role: "coach" },
  viewer: { role: "coach", admin: false, viewingAsCoach: false, accountId: "a1", username: "sam" },
  waitingFor: null,
};

describe("Header", () => {
  it("shows the account menu by name, at every width, to anyone signed in", async () => {
    const dev: SignedIn = { account: null, viewer: { role: "coach", admin: true, viewingAsCoach: false, accountId: null, username: null }, waitingFor: null };
    const waiting: SignedIn = { account, viewer: null, waitingFor: "invite" };
    for (const [state, name] of [[coach, "sam"], [dev, "Admin"], [waiting, "sam"]] as const) {
      const button = menuButton(await render(state));
      expect(button?.[1]).toBe(name);
      expect(button?.[0]).not.toMatch(/\bhidden\b/);
    }
  });

  it("shows no account menu to someone signed out", async () => {
    expect(menuButton(await render(null))).toBeNull();
  });
});
