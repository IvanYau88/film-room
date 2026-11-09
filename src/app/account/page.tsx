import type { Metadata } from "next";
import { safeNext } from "@/auth/config";
import { pageSignedIn } from "@/auth/server";
import { ChangePasswordForm } from "@/components/account-forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your account" };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

/** Any signed-in account: change its password. After the coach's reset, every page sends you here first. */
export default async function AccountPage({ searchParams }: Props) {
  const raw = (await searchParams).next;
  const next = safeNext(Array.isArray(raw) ? raw[0] : raw);
  const { account } = await pageSignedIn("/account");

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
      {account ? (
        <>
          <p className="mt-1 text-soft">
            Signed in as <span className="font-medium text-ink">{account.username}</span>.
          </p>
          {account.passwordTemporary && (
            <p role="status" className="mt-4 rounded-lg bg-coaching-bg p-3 text-sm">
              Your coach reset your password. Choose your own to carry on.
            </p>
          )}
          <h2 className="mb-2 mt-6 font-medium">Change password</h2>
          <ChangePasswordForm next={next} temporary={account.passwordTemporary} />
        </>
      ) : (
        <p className="mt-2 text-soft">This is a development sign-in, which has no account or password.</p>
      )}
    </div>
  );
}
