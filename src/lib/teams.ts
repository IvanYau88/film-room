import type { Film, Player } from "./types";

/** Our own team, in `players.team` and `films.teams`. */
export const OUR_TEAM = "";

/** The player's team: `OUR_TEAM` for our own players. */
export const teamOf = (p: Pick<Player, "team">): string => p.team ?? OUR_TEAM;

export const isOurs = (p: Pick<Player, "team">): boolean => teamOf(p) === OUR_TEAM;

/** The teams playing in a film; our team alone unless the coach set others. */
export const filmTeams = (film: Pick<Film, "teams">): string[] => (film.teams?.length ? film.teams : [OUR_TEAM]);

/** The players who can be named on a film: those on the teams playing in it. */
export function rosterFor<P extends Pick<Player, "team">>(players: readonly P[], film: Pick<Film, "teams">): P[] {
  const teams = new Set(filmTeams(film));
  return players.filter((p) => teams.has(teamOf(p)));
}

/** Every other team on the roster, by name. */
export function otherTeams(players: readonly Pick<Player, "team">[]): string[] {
  return [...new Set(players.map(teamOf).filter((t) => t !== OUR_TEAM))].sort((a, b) => a.localeCompare(b));
}
