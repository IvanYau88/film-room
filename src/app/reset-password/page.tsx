import type { Metadata } from "next";
import Link from "next/link";
import { hashResetToken, isResetToken } from "@/auth/password-reset";
import { ResetPasswordForm } from "@/components/password-reset-forms";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
// The link's token is in this page's address: never hand it to another site.
export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };

type Props = { searchParams: Promise<{ token?: string | string[] }> };

/** Public, from an emailed reset link. Opening the page only looks the link up; setting the password uses it. */
export default async function ResetPasswordPage({ searchParams }: Props) {
  const raw = (await searchParams).token;
  const token = Array.isArray(raw) ? raw[0] : raw;
  const usable = isResetToken(token) && (await (await getRepo()).passwordResetUsable(hashResetToken(token)));

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Choose a new password</h1>
      {usable ? (
        <>
          <p className="mt-1 mb-5 text-muted-foreground">Every device signed in to your account is signed out when you save it.</p>
          <ResetPasswordForm token={token!} />
        </>
      ) : (
        <p className="mt-2 text-muted-foreground">
          This link has expired or was already used.{" "}
          <Link href="/forgot-password" className="whitespace-nowrap font-medium text-primary underline-offset-4 hover:underline">
            Ask for a new link
          </Link>
        </p>
      )}
    </div>
  );
}
