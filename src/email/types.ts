export type Env = Record<string, string | undefined>;

/** One plain-text email to one address. */
export interface Email {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** Which provider sends, for the server log only: never shown on screen. */
  readonly provider: string;
  /** Hands the email to the provider; throws when it is refused. */
  send(email: Email): Promise<void>;
}
