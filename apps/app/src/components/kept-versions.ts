import { isRealFreeTierAccount, type PlatformSnapshot } from "../state/types.ts";

export const FREE_KEPT_VERSIONS = 5;

export function isVersionGone(snapshot: PlatformSnapshot, snapshotId: string | undefined): boolean {
  const { snapshots } = snapshot.snapshotHistory;
  if (!snapshotId || snapshots.length === 0) return false;
  const kept = isRealFreeTierAccount(snapshot) ? snapshots.slice(0, FREE_KEPT_VERSIONS) : snapshots;
  return !kept.some((version) => version.id === snapshotId);
}
