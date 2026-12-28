import { Home } from "lucide-react";
import { Button } from "@repo/ui";
import type { PlatformStore, UnavailableReason } from "../state/platform-store.ts";

const COPY: Readonly<Record<UnavailableReason, { readonly label: string; readonly title: string; readonly body: string }>> = {
  page: {
    label: "404",
    title: "This page does not exist",
    body: "The address may be mistyped, or the page has moved.",
  },
  project: {
    label: "404",
    title: "This project does not exist",
    body: "It may have been deleted, or it belongs to another account.",
  },
  sign_in: {
    label: "Sign in",
    title: "Sign in to open this project",
    body: "Projects are private to the account that made them. After you sign in you will find it under Your projects.",
  },
};

export function UnavailablePage({
  reason,
  store,
}: {
  readonly reason: UnavailableReason;
  readonly store: PlatformStore;
}) {
  const copy = COPY[reason];
  return (
    <main
      data-obsidian="hero-glow"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-14 text-center"
    >
      <p className="font-mono text-xs text-muted-foreground">{copy.label}</p>
      <h1
        id="home-heading"
        tabIndex={-1}
        className="text-3xl font-semibold tracking-tighter text-foreground outline-none sm:text-5xl"
      >
        {copy.title}
      </h1>
      <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">{copy.body}</p>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-3">
        {reason === "sign_in" && (
          <Button
            data-auth-url="/api/auth/google/start?mode=signin"
            onClick={() => void store.startGoogleAuth("signin")}
          >
            Sign in with Google
          </Button>
        )}
        <Button variant={reason === "sign_in" ? "outline" : "primary"} onClick={() => store.returnHome()}>
          <Home className="size-4" aria-hidden="true" />
          <span>Go to the home page</span>
        </Button>
      </div>
    </main>
  );
}
