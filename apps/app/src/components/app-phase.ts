import type { Workspace } from "@repo/contracts";
import type { PlatformSnapshot } from "../state/types.ts";

export type AppPhase = "building" | "starting" | "running" | "broken" | "stopped" | "empty";

const STARTS_APP = /\b(?:install|ci|dev|start|preview|vite)\b/;

export function isWorkspaceOpening({ activeWorkspace, route }: PlatformSnapshot): boolean {
  return route.kind === "studio" && activeWorkspace?.id !== route.workspaceId;
}

export function findShownProject(snapshot: PlatformSnapshot): Workspace | null {
  const { activeWorkspace, route, workspaces } = snapshot;
  if (route.kind !== "studio" || !isWorkspaceOpening(snapshot)) return activeWorkspace;
  return workspaces.find((item) => item.id === route.workspaceId) ?? null;
}

function isStartRunning(terminal: PlatformSnapshot["terminal"]): boolean {
  const running: string[] = [];
  for (const { stream, data } of terminal) {
    const line = stream === "system" ? data.trim() : "";
    if (line.startsWith("$ ")) running.push(line);
    else if (line.startsWith("[exit ")) running.pop();
  }
  return running.some((command) => STARTS_APP.test(command));
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function resolveAppPhase(snapshot: PlatformSnapshot): AppPhase {
  const { autoRepair, busyChat, chatIntent, previewState, runtimeStatus, viewState } = snapshot;
  if (autoRepair.active || (busyChat && chatIntent !== "discuss")) return "building";
  if (runtimeStatus === "error" || previewState?.crashed) return "broken";
  if (isWorkspaceOpening(snapshot) || viewState === "STUDIO_BOOTING" || runtimeStatus !== "ready") return "starting";
  if (snapshot.activePreviewUrl) return autoRepair.manualError ? "broken" : "running";
  if (snapshot.startingApp || isStartRunning(snapshot.terminal)) return "starting";
  if (autoRepair.manualError) return "broken";
  return Object.keys(snapshot.files).length > 0 ? "stopped" : "empty";
}
