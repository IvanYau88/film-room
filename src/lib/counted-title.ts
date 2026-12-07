/** A page title with "(n) " in front while n things wait (drafts to review), like an inbox; no prefix at 0. */
export function countedTitle(title: string, n: number): string {
  const base = title.replace(/^\(\d+\) /, "");
  return n > 0 ? `(${n}) ${base}` : base;
}
