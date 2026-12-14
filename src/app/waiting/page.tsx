import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { homeFor, pageSignedIn } from "@/auth/server";
import { JoinTeamForm } from "@/components/account-forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Almost there" };

/** Any signed-in account that is not on the team yet sees this and nothing else. */
export default async function WaitingPage() {
  const signedIn = await pageSignedIn("/waiting");
  if (signedIn.viewer) redirect(homeFor(signedIn.viewer));
  const username = signedIn.account?.username;

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      {signedIn.waitingFor === "roster" ? (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">You&rsquo;re on the team</h1>
          <p className="mt-2 text-muted-foreground">
            Your coach still needs to link <span className="font-medium text-foreground">{username}</span> to your name on the roster. Once they do, your clips show up
            here; reload the page to check.
          </p>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">Waiting for an invite</h1>
          <p className="mt-2 text-muted-foreground">
            Your account <span className="font-medium text-foreground">{username}</span> is ready, but it is not on a team yet. Open the invite link from your coach, or
            type the invite code here.
          </p>
          <div className="mt-5 panel rounded-2xl p-4">
            <JoinTeamForm next="/waiting" />
          </div>
        </>
      )}
      <p className="mt-5 text-sm">
        <Link href="/account" className="font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground">
          Change your password
        </Link>
      </p>
    </div>
  );
}
