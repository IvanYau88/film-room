import type { Metadata } from "next";
import { pageSignedIn } from "@/auth/server";
import { ChangePasswordForm, EmailForm } from "@/components/account-forms";
import { Button } from "@/components/ui/button";
import { getRepo } from "@/db";
import { emailConfig } from "@/email";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your account" };

/**
 * Any signed-in account: change its password, its own email for reset links when the site can send email,
 * and sign out (the header has no room for that on a phone).
 */
export default async function AccountPage() {
  const { account } = await pageSignedIn("/account");
  const email = account && emailConfig().ready ? await (await getRepo()).getOwnEmail(account.id) : null;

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
          {email && (
            <>
              <h2 className="mb-2 mt-6 font-medium">Email for password resets</h2>
              <EmailForm initial={email} />
            </>
          )}
        </>
      ) : (
        <p className="mt-2 text-muted-foreground">This is a development sign-in, which has no account or password.</p>
      )}
      <form action="/api/auth/sign-out" method="post" className="mt-6">
        <Button type="submit" variant="outline" className="w-full">
          Sign out
        </Button>
      </form>
    </div>
  );
}
