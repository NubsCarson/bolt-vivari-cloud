import { keptVersions } from "../state/project-saves.ts";
import type { PlatformSnapshot } from "../state/types.ts";

export function isVersionGone(snapshot: PlatformSnapshot, snapshotId: string | undefined): boolean {
  const { snapshots } = snapshot.snapshotHistory;
  if (!snapshotId || snapshots.length === 0) return false;
  return !keptVersions(snapshot, snapshots).some((version) => version.id === snapshotId);
}
