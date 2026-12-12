"use client";

import type { Player } from "@/lib/types";

interface Props {
  roster: Player[];
  selected: string[];
  onChange: (ids: string[]) => void;
}

/** Toggle chips for assigning a clip to roster players. */
export function PlayerPicker({ roster, selected, onChange }: Props) {
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Players in this clip">
      {roster.map((p) => {
        const on = selected.includes(p.id);
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(p.id)}
            className={`min-h-9 rounded-full border px-3 text-sm font-medium transition-colors ${
              on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted"
            }`}
          >
            {p.name}
          </button>
        );
      })}
    </div>
  );
}
