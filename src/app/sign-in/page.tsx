import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNext } from "@/auth/config";
import { authConfig, getSignedIn } from "@/auth/server";
import { DevSignIn, SignInForm } from "@/components/sign-in-form";
import { getRepo } from "@/db";
import { emailConfig } from "@/email";
import { isOurs } from "@/lib/teams";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

/** Public. Sign in or create an account; in local development without `AUTH_SECRET`, also "sign in as". */
export default async function SignInPage({ searchParams }: Props) {
  const raw = (await searchParams).next;
  const next = safeNext(Array.isArray(raw) ? raw[0] : raw);
  const config = authConfig();
  const signedIn = await getSignedIn(config);
  if (signedIn) redirect(signedIn.viewer ? next : "/waiting");

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 text-muted-foreground">Players see their own clips. New here? Make an account, then join with your coach&rsquo;s invite link.</p>
      {config.problems.length > 0 && (
        <div role="alert" className="mt-4 space-y-1 rounded-lg bg-negative-bg p-3 text-sm text-negative">
          {config.problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <div className="mt-5 space-y-5">
        <SignInForm next={next} canEmail={emailConfig().ready} />
        {config.devSignIn && <DevSignIn next={next} players={(await (await getRepo()).listPlayers()).filter(isOurs).map(({ id, name }) => ({ id, name }))} />}
      </div>
    </div>
  );
}
