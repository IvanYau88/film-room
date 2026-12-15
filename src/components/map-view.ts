import type { Vec2 } from "@/tracking/field";

/**
 * How the coach likes a film's field map: which way round it is drawn and the colours of its parts. Kept per
 * film in the browser, since the camera's side and the shirts change from film to film.
 */
export type Rotation = 0 | 90 | 180 | 270;

/** The parts of the map the coach can colour. */
export const COLOUR_PARTS = ["A", "B", "disc", "space"] as const;
export type ColourPart = (typeof COLOUR_PARTS)[number];

export interface MapView {
  rotation: Rotation;
  /** A colour from PALETTE per part; a part left out keeps its automatic colour. */
  colours: Partial<Record<ColourPart, PaletteName>>;
}

/** The colours offered in the dropdowns: plain shirt and cone colours, easy to tell apart on grass. */
export const PALETTE = {
  white: { label: "White", css: "#ffffff" },
  black: { label: "Black", css: "#111111" },
  grey: { label: "Grey", css: "#9ca3af" },
  red: { label: "Red", css: "#ef4444" },
  orange: { label: "Orange", css: "#f97316" },
  yellow: { label: "Yellow", css: "#facc15" },
  lime: { label: "Lime", css: "#a3e635" },
  teal: { label: "Teal", css: "#14b8a6" },
  "light-blue": { label: "Light blue", css: "#7dd3fc" },
  blue: { label: "Blue", css: "#3b82f6" },
  navy: { label: "Navy", css: "#1e3a8a" },
  purple: { label: "Purple", css: "#a855f7" },
  pink: { label: "Pink", css: "#f472b6" },
  maroon: { label: "Maroon", css: "#7f1d1d" },
} as const;
export type PaletteName = keyof typeof PALETTE;

export const DEFAULT_VIEW: MapView = { rotation: 0, colours: {} };

const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];

/** The next quarter turn, clockwise. */
export function nextRotation(r: Rotation): Rotation {
  return ROTATIONS[(ROTATIONS.indexOf(r) + 1) % 4]!;
}

/** Every film's view, from what the browser stored; anything unreadable is left out. */
export function parseViews(raw: string | null): Record<string, MapView> {
  let doc: unknown;
  try {
    doc = JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return {};
  const out: Record<string, MapView> = {};
  for (const [film, v] of Object.entries(doc as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const { rotation, colours } = v as { rotation?: unknown; colours?: unknown };
    const view: MapView = { rotation: ROTATIONS.includes(rotation as Rotation) ? (rotation as Rotation) : 0, colours: {} };
    if (colours && typeof colours === "object") {
      for (const part of COLOUR_PARTS) {
        const c = (colours as Record<string, unknown>)[part];
        if (typeof c === "string" && c in PALETTE) view.colours[part] = c as PaletteName;
      }
    }
    out[film] = view;
  }
  return out;
}

/** The size of the drawing, metres across and down, for a field `length` by `width` turned `rotation`. */
export function viewSize(length: number, width: number, rotation: Rotation): [number, number] {
  return rotation === 0 || rotation === 180 ? [length, width] : [width, length];
}

/**
 * A field point (x along the length from end A, y across) where it is drawn with the field turned `rotation`
 * degrees clockwise. Points are moved, not the drawing, so names and dots stay upright.
 */
export function rotatePoint([x, y]: Vec2, length: number, width: number, rotation: Rotation): Vec2 {
  switch (rotation) {
    case 90:
      return [width - y, x];
    case 180:
      return [length - x, width - y];
    case 270:
      return [y, length - x];
    default:
      return [x, y];
  }
}

/** The parts of the map the coach can switch off. */
export const LAYERS = ["teamA", "teamB", "unknown", "names", "marking", "disc", "discTrail", "space", "zones", "trail", "lines"] as const;
export type Layer = (typeof LAYERS)[number];

/** While following a player: everyone else drawn as normal, faded or left out. */
export const OTHERS = ["fade", "hide", "show"] as const;
export type Others = (typeof OTHERS)[number];

export const DOT_SIZES = { small: 0.75, medium: 1, large: 1.35 } as const;
export type DotSize = keyof typeof DOT_SIZES;

/** What the map draws, the same for every film in this browser. */
export interface MapLayers {
  show: Record<Layer, boolean>;
  others: Others;
  dotSize: DotSize;
}

export const DEFAULT_LAYERS: MapLayers = {
  // Field control colours the whole field, so it is the coach's to switch on (the Game view always has it).
  show: Object.fromEntries(LAYERS.map((l) => [l, l !== "zones"])) as Record<Layer, boolean>,
  others: "fade",
  dotSize: "medium",
};

/** How faded everyone else is while following a player (`others: "fade"`). */
export const FADED_OPACITY = 0.2;

/** The stored layers; anything missing or unreadable keeps its default. */
export function parseLayers(raw: string | null): MapLayers {
  let doc: unknown;
  try {
    doc = JSON.parse(raw ?? "{}");
  } catch {
    return DEFAULT_LAYERS;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return DEFAULT_LAYERS;
  const { show, others, dotSize } = doc as { show?: unknown; others?: unknown; dotSize?: unknown };
  const out: MapLayers = {
    show: { ...DEFAULT_LAYERS.show },
    others: OTHERS.includes(others as Others) ? (others as Others) : DEFAULT_LAYERS.others,
    dotSize: typeof dotSize === "string" && dotSize in DOT_SIZES ? (dotSize as DotSize) : DEFAULT_LAYERS.dotSize,
  };
  if (show && typeof show === "object") {
    for (const l of LAYERS) {
      const v = (show as Record<string, unknown>)[l];
      if (typeof v === "boolean") out.show[l] = v;
    }
  }
  return out;
}

/** The layers to store, or null when they are all the defaults. */
export function serializeLayers(v: MapLayers): string | null {
  const same = v.others === DEFAULT_LAYERS.others && v.dotSize === DEFAULT_LAYERS.dotSize && LAYERS.every((l) => v.show[l] === DEFAULT_LAYERS.show[l]);
  return same ? null : JSON.stringify(v);
}

/**
 * How opaque a player's dot is: 1, or faded while another player is followed and on the map; null when it is
 * not drawn at all (its team is switched off, or everyone else is hidden while following). The followed player
 * is always drawn.
 */
export function dotOpacity(
  team: "A" | "B" | null,
  isFollowed: boolean,
  followedOnMap: boolean,
  layers: MapLayers,
): number | null {
  if (isFollowed) return 1;
  const shown = team === "A" ? layers.show.teamA : team === "B" ? layers.show.teamB : layers.show.unknown;
  if (!shown) return null;
  if (!followedOnMap) return 1;
  return layers.others === "hide" ? null : layers.others === "fade" ? FADED_OPACITY : 1;
}
