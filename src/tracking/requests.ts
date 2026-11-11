/**
 * "Track this film" requests (README "Player tracking"): the timings the review screen and the helper
 * routes agree on. The helper polls about every 20 seconds and reports at least every 10 while it works.
 */

/** The helper counts as online when it called the site (asked for work or reported on it) this recently. */
export const HELPER_ONLINE_SEC = 90;

/** A claimed request the helper has not touched for this long is stalled, and the next helper to ask takes it over. */
export const REQUEST_STALE_SEC = 10 * 60;

/** Longest note or failure reason the helper may attach. */
export const MAX_REQUEST_TEXT = 500;
