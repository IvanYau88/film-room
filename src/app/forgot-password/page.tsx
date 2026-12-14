import type { Metadata } from "next";
import Link from "next/link";
import { ForgotPasswordForm } from "@/components/password-reset-forms";
import { emailConfig } from "@/email";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Forgot password" };

/** Public: ask for a password reset link. Where the site cannot send email, the coach resets it instead. */
export default function ForgotPasswordPage() {
  return (
    <div className="mx-auto max-w-sm pt-6 sm:pt-12">
      <h1 className="text-2xl font-semibold tracking-tight">Forgot password</h1>
      {emailConfig().ready ? (
        <>
          <p className="mt-1 mb-5 text-muted-foreground">Type your username or email. If your account has a confirmed email, we send it a link to choose a new password.</p>
          <ForgotPasswordForm />
        </>
      ) : (
        <p className="mt-2 text-muted-foreground">
          Ask your coach to reset it.{" "}
          <Link href="/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
            Back to sign in
          </Link>
        </p>
      )}
    </div>
  );
}
