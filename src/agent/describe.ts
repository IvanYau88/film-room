import type { AgentEvent } from "./types";

/** Plain-language line for the activity feed. */
export function describeEvent(event: AgentEvent, nameOf: (playerId: string) => string | undefined): string {
  switch (event.type) {
    case "drafted":
      return `Drafted a clip: ${event.summary}`;
    case "undone":
      return "Removed the last clip.";
    case "extended":
      return "Made the last clip longer.";
    case "marked": {
      const names = event.playerIds.map(nameOf).filter(Boolean).join(", ");
      const asked = event.unresolved.length ? ` Not sure who "${event.unresolved.join('", "')}" is - pick below.` : "";
      return `${names ? `Added ${names} to the last clip.` : "No one added."}${asked}`;
    }
    case "ignored":
      return `Skipped "${event.text}" (${event.reason}).`;
    case "notice":
      return event.message;
  }
}
