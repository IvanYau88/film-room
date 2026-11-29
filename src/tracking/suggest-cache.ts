/**
 * The frames route works out name suggestions for every request (`links.ts`, with the looks learned from the
 * coach's names, `look-metric.ts`). While the video plays it is asked for a new window every few seconds with
 * the same names, so the last few results are kept per server instance, keyed by everything they depend on.
 */
import type { Suggestion, TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS, linkContext, suggestLabels, type LinkContext, type LinkParams } from "./links";
import { learnLooks } from "./look-metric";

const KEEP = 4;
const cache = new Map<string, { suggestions: Map<number, Suggestion>; ctx: LinkContext }>();

export interface SuggestInput {
  runId: string;
  tracks: TrackEnds[];
  labels: TrackLabel[];
  hidden: readonly number[];
  rejected: Map<string, Set<number>>;
  sceneCuts: number[];
  aspect: number;
  /** The run's link numbers (`linkParamsFor`); DEFAULT_LINKS when left out. */
  params?: LinkParams;
}

/** What the suggestions depend on that the coach can change: names, hidden tracks and "Not them" answers. */
export function suggestKey({ runId, labels, hidden, rejected, params }: SuggestInput): string {
  const names = labels.map((l) => `${l.trackId}:${l.playerId}:${l.startT}:${l.endT}`).sort();
  const no = [...rejected].map(([p, ts]) => `${p}:${[...ts].sort((a, b) => a - b).join(",")}`).sort();
  return `${runId}|${params?.lookSame.mean ?? ""}|${names.join(";")}|${[...hidden].sort((a, b) => a - b).join(",")}|${no.join(";")}`;
}

/** Suggestions for the visible tracks (`tracks` and `labels` already without hidden ones), from the cache if unchanged. */
export function cachedSuggestions(input: SuggestInput): Map<number, Suggestion> {
  return cachedLinks(input).suggestions;
}

/**
 * The suggestions and the link context they came from (looks learned from the coach's names), for the
 * picker's shortlist (`shortlist`), from the cache if unchanged.
 */
export function cachedLinks(input: SuggestInput): { suggestions: Map<number, Suggestion>; ctx: LinkContext } {
  const key = suggestKey(input);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used last, so the oldest goes first.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const learned = learnLooks(input.tracks, input.labels, input.sceneCuts, input.params ?? DEFAULT_LINKS);
  const suggestions = suggestLabels(learned.tracks, input.labels, input.sceneCuts, input.aspect, learned.params, input.rejected);
  const ctx = linkContext(learned.tracks, input.labels, input.sceneCuts, input.aspect, learned.params, input.rejected);
  const out = { suggestions, ctx };
  cache.set(key, out);
  while (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return out;
}
