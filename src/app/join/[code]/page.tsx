import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { normalizeInviteCode } from "@/auth/code-format";
import { getSignedIn, homeFor } from "@/auth/server";
import { isInviteCode } from "@/auth/team-codes";
import { JoinTeamForm } from "@/components/account-forms";
import { SignInForm } from "@/components/sign-in-form";
import { getRepo } from "@/db";
import { emailConfig } from "@/email";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Join the team" };

type Props = { params: Promise<{ code: string }> };

/**
 * Public: the coach's invite link. Signed out, make an account (or sign in) and join in one go; signed in
 * but not on the team, join with one click. Invite codes are long and random, so showing whether one is
 * current gives nothing away.
 */
export default async function JoinPage({ params }: Props) {
  const code = normalizeInviteCode((await params).code).slice(0, 64);
  const [signedIn, invite] = await Promise.all([getSignedIn(), (await getRepo()).getInviteCode()]);
  if (signedIn?.viewer) redirect(homeFor(signedIn.viewer));
  const valid = isInviteCode(code, invite);

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Join the team</h1>
      {!valid ? (
        <>
          <p role="alert" className="mt-3 rounded-lg bg-negative-bg p-3 text-sm text-negative">
            This invite link is not working any more. Ask your coach for the current one.
          </p>
          <p className="mt-4 text-sm">
            <Link href="/sign-in" className="font-medium underline underline-offset-2">
              Go to sign in
            </Link>
          </p>
        </>
      ) : signedIn ? (
        <>
          <p className="mt-1 text-muted-foreground">
            You are signed in as <span className="font-medium text-foreground">{signedIn.account?.username}</span>. Join to see your clips once your coach links you to
            your name.
          </p>
          <div className="mt-5 panel rounded-2xl p-4">
            <JoinTeamForm code={code} />
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-muted-foreground">Make an account with a username and password, or sign in if you have one. No email needed.</p>
          <div className="mt-5">
            <SignInForm next="/" code={code} initialMode="sign-up" canEmail={emailConfig().ready} />
          </div>
        </>
      )}
    </div>
  );
}
