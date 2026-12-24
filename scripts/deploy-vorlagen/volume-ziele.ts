/** Compose kennt „quelle:ziel[:optionen]“ und die Langform, etwa für schreibgeschützte Passwortdateien. */
export type ComposeVolume = string | { target: string };

export function volumeZiele(volumes: ComposeVolume[] = []) {
  return volumes.map((volume) => (typeof volume === "string" ? volume.split(":")[1]! : volume.target));
}
