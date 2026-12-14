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

/** The rendered header's name (`title` "Signed in as ..."). */
function nameTag(html: string): string {
  const match = html.match(/<span [^>]*title="Signed in as [^"]*"[^>]*>/);
  if (!match) throw new Error(`no name in ${html}`);
  return match[0];
}

const account = { id: "a1", username: "sam", role: null, playerId: null, admin: false, sessionVersion: 1 };
const coach: SignedIn = {
  account: { ...account, role: "coach" },
  viewer: { role: "coach", admin: false, viewingAsCoach: false, accountId: "a1", username: "sam" },
  waitingFor: null,
};

describe("Header", () => {
  it("shows no divider before the name when there are no nav links (waiting)", async () => {
    expect(nameTag(await render({ account, viewer: null, waitingFor: "invite" }))).not.toMatch(/\bborder-l\b/);
  });

  it("divides the name from the coach's nav links", async () => {
    expect(nameTag(await render(coach))).toMatch(/\bborder-l\b/);
  });

  it("links to the account page by name, at every width, for anyone signed in", async () => {
    const dev: SignedIn = { account: null, viewer: { role: "coach", admin: true, viewingAsCoach: false, accountId: null, username: null }, waitingFor: null };
    for (const state of [coach, dev, { account, viewer: null, waitingFor: "invite" } satisfies SignedIn]) {
      const link = (await render(state)).match(/<a [^>]*href="\/account"[^>]*>([^<]*)<\/a>/);
      expect(link?.[1]).toBe("Account");
      expect(link?.[0]).not.toMatch(/\bhidden\b/);
    }
  });

  it("shows no account link to someone signed out", async () => {
    expect(await render(null)).not.toContain('href="/account"');
  });
});
