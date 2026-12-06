import { NativeDialog } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { CloudPanel } from "./CloudPanel.tsx";

export interface CloudDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

export function CloudDialog({ snapshot, store }: CloudDialogProps) {
  const open = snapshot.openModal === "cloud";

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => store.openModal(next ? "cloud" : null)}
      title="Cloud Deploy & Integrations"
      description="Deploy 1-click to VibeCloud with R2 Turbo Cache v8, connect Supabase or Vercel, or inspect our Phase 2 Eliza Cloud seam."
      className="w-[min(94vw,50rem)]"
    >
      <CloudPanel snapshot={snapshot} store={store} />
    </NativeDialog>
  );
}
