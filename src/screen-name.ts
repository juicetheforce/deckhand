/**
 * What a screen is called wherever one is named: the monitor's own name, the
 * connector after it when another has the same, and a laptop's own screen as
 * that. Import-free, so the editor names them alike.
 */
export interface NamedScreen {
  connector: string;
  /** The monitor's name, from its EDID. */
  name?: string;
  builtIn: boolean;
}

export const BUILT_IN = 'Built-in screen';

/** Its name alone: what a config keeps, to name a screen that is not connected. */
export function ownName(s: NamedScreen): string {
  return s.builtIn ? BUILT_IN : (s.name ?? s.connector);
}

export function screenName(s: NamedScreen, all: ReadonlyArray<NamedScreen>): string {
  const name = ownName(s);
  return name !== s.connector && all.some((o) => o.connector !== s.connector && ownName(o) === name) ? `${name} · ${s.connector}` : name;
}
