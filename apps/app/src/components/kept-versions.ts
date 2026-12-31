import { isRealFreeTierAccount, type PlatformSnapshot } from "../state/types.ts";

export const FREE_KEPT_VERSIONS = 5;
const AUTOMATIC_LABEL = /^(?:v\d+|Rewind|Checkpoint)$/;

export function isVersionGone(snapshot: PlatformSnapshot, snapshotId: string | undefined): boolean {
  const [newest, ...older] = snapshot.snapshotHistory.snapshots;
  if (!snapshotId || !newest) return false;
  const named = older.filter((version) => !AUTOMATIC_LABEL.test(version.label));
  const unnamed = older.filter((version) => AUTOMATIC_LABEL.test(version.label));
  const longestFirst = [newest, ...named, ...unnamed];
  const kept = isRealFreeTierAccount(snapshot) ? longestFirst.slice(0, FREE_KEPT_VERSIONS) : longestFirst;
  return !kept.some((version) => version.id === snapshotId);
}
