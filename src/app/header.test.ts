import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SignedIn } from "@/auth/viewer";

const signedIn = vi.hoisted(() => ({ current: null as SignedIn | null }));
vi.mock("@/auth/server", () => ({ getSignedIn: async () => signedIn.current }));

const { Header } = await import("./header");

/** The rendered header's account-name link (the one to /account). */
async function nameLink(state: SignedIn): Promise<string> {
  signedIn.current = state;
  const html = renderToStaticMarkup(await Header());
  const match = html.match(/<a [^>]*href="\/account"[^>]*>/);
  if (!match) throw new Error(`no account link in ${html}`);
  return match[0];
}

const account = { id: "a1", username: "sam", role: null, playerId: null, admin: false, sessionVersion: 1 };

describe("Header", () => {
  it("shows no divider before the name when there are no nav links (waiting)", async () => {
    const link = await nameLink({ account, viewer: null, waitingFor: "invite" });
    expect(link).not.toMatch(/\bborder-l\b/);
  });

  it("divides the name from the coach's nav links", async () => {
    const link = await nameLink({
      account: { ...account, role: "coach" },
      viewer: { role: "coach", admin: false, viewingAsCoach: false, accountId: "a1", username: "sam" },
      waitingFor: null,
    });
    expect(link).toMatch(/\bborder-l\b/);
  });
});
