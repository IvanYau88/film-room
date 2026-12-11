/** A new coach's setup, in order; each step is done once the thing it asks for exists. */
export interface SetupStep {
  key: "roster" | "film" | "clips" | "invite";
  title: string;
  detail: string;
  href: string | null;
  done: boolean;
}

export function setupSteps(s: { players: number; films: number; clips: number; teamAccounts: number }): SetupStep[] {
  return [
    { key: "roster", title: "Add your roster", detail: "Names (and numbers) let clips and voice tagging find the right player.", href: "/roster", done: s.players > 0 },
    { key: "film", title: "Add a film", detail: "Paste a YouTube link above; the review opens right away.", href: null, done: s.films > 0 },
    { key: "clips", title: "Tag your first clips", detail: "Press S at the start of a play and E at the end, or turn on Voice and talk.", href: null, done: s.clips > 0 },
    { key: "invite", title: "Invite your players", detail: "Make an invite link on the Team page; each player sees only their own clips.", href: "/players", done: s.teamAccounts > 0 },
  ];
}
