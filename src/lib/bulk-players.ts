/** A clip's players with `playerId` added or removed; null when that changes nothing (no request needed). */
export function withPlayer(playerIds: readonly string[], playerId: string, add: boolean): string[] | null {
  const has = playerIds.includes(playerId);
  if (add === has) return null;
  return add ? [...playerIds, playerId] : playerIds.filter((id) => id !== playerId);
}
