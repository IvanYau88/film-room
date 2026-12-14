import type { Metadata } from "next";
import Link from "next/link";
import { readEmailToken } from "@/auth/email";
import { authConfig } from "@/auth/server";
import { ConfirmEmailForm } from "@/components/password-reset-forms";
import { getRepo } from "@/db";

export const dynamic = "force-dynamic";
// The link's token is in this page's address: never hand it to another site.
export const metadata: Metadata = { title: "Confirm your email", referrer: "no-referrer" };

type Props = { searchParams: Promise<{ token?: string | string[] }> };

/** Public, from the emailed confirmation link: the button confirms, so opening the link alone does not. */
export default async function VerifyEmailPage({ searchParams }: Props) {
  const raw = (await searchParams).token;
  const token = Array.isArray(raw) ? raw[0] : raw;
  const { secret } = authConfig();
  const link = secret ? readEmailToken(token, secret) : null;
  const own = link ? await (await getRepo()).getOwnEmail(link.accountId) : null;
  const current = own?.email === link?.email;

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Confirm your email</h1>
      {link && token && current && own?.verified ? (
        <p className="mt-2 text-muted-foreground">
          <span className="font-medium [overflow-wrap:anywhere] text-foreground">{link.email}</span> is confirmed. If you forget your password, you can reset it from the sign-in page.
        </p>
      ) : link && token && current ? (
        <div className="mt-5">
          <ConfirmEmailForm token={token} email={link.email} />
        </div>
      ) : link ? (
        <p className="mt-2 text-muted-foreground">This link is for an email the account no longer uses.</p>
      ) : (
        <p className="mt-2 text-muted-foreground">
          This link has expired. Save your email on{" "}
          <Link href="/account" className="font-medium text-primary underline-offset-4 hover:underline">
            your account page
          </Link>{" "}
          again to get a new one.
        </p>
      )}
    </div>
  );
}
