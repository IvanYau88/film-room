import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { newInviteCode } from "@/auth/team-codes";
import { getRepo } from "@/db";
import { route } from "../../_lib";

/** Coach: make a new invite code, which turns the previous link off. */
export const POST = route(async () => {
  await coachOnly();
  const code = newInviteCode();
  await (await getRepo()).setInviteCode(code);
  return NextResponse.json({ code }, { status: 201 });
});

/** Coach: turn invites off. Accounts that already joined stay on the team. */
export const DELETE = route(async () => {
  await coachOnly();
  await (await getRepo()).deleteInviteCode();
  return new NextResponse(null, { status: 204 });
});
