import type { Metadata } from "next";
import { pageSignedIn } from "@/auth/server";
import { ChangePasswordForm } from "@/components/account-forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your account" };

/** Any signed-in account: change its password. */
export default async function AccountPage() {
  const { account } = await pageSignedIn("/account");

  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
      {account ? (
        <>
          <p className="mt-1 text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{account.username}</span>.
          </p>
          <h2 className="mb-2 mt-6 font-medium">Change password</h2>
          <ChangePasswordForm />
        </>
      ) : (
        <p className="mt-2 text-muted-foreground">This is a development sign-in, which has no account or password.</p>
      )}
    </div>
  );
}
