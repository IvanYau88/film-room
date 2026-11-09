import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNext } from "@/auth/config";
import { authConfig, getViewer } from "@/auth/server";
import { DevSignIn, SignInForm } from "@/components/sign-in-form";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

/** Public. Email code sign-in, or in local development without Supabase, "sign in as". */
export default async function SignInPage({ searchParams }: Props) {
  const raw = (await searchParams).next;
  const next = safeNext(Array.isArray(raw) ? raw[0] : raw);
  const config = authConfig();
  if (await getViewer(config)) redirect(next);

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 text-soft">Players see their own clips. Your coach adds your email to the roster.</p>
      {config.problems.length > 0 && (
        <div role="alert" className="mt-4 space-y-1 rounded-lg bg-negative-bg p-3 text-sm text-negative">
          {config.problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <div className="mt-5">
        {config.devSignIn ? (
          <DevSignIn next={next} players={(await (await getRepo()).listPlayers()).map(({ id, name }) => ({ id, name }))} />
        ) : (
          <SignInForm next={next} />
        )}
      </div>
    </div>
  );
}
