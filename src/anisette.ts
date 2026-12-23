import { useStore } from "./StoreContext";

/** In the order they are tried when the chosen server fails. */
export const ANISETTE_SERVERS = [
  ["ani.iloader.app", "iloader"],
  ["mac-ani.jkcoxson.com", "Jkcoxson"],
  ["new.ani.sidestore.io", "SideStore (.io)"],
  ["ani3.stikstore.app", "StikStore"],
  ["ani2.iloader.app", "iloader (secondary)"],
] as const;

export const useAnisetteServer = () =>
  useStore<string>("anisetteServer3-1", ANISETTE_SERVERS[0][0]);

/**
 * The chosen server, then the others. A custom server stays alone: someone who
 * runs their own may not want their sign-in to go through another one.
 */
export const anisetteCandidates = (chosen: string): string[] => {
  const known: string[] = ANISETTE_SERVERS.map(([server]) => server);
  if (!known.includes(chosen)) return [chosen];
  return [chosen, ...known.filter((server) => server !== chosen)];
};
