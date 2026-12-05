import fs from "node:fs";
import path from "node:path";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import * as Workers from "@alchemy.run/cloudflare/Workers";
import * as Alchemy from "alchemy";
import type { State } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import {
  assertStageGuard,
  hashAssetDirectory,
  resolveAlchemyStateLayer,
  resolveStage,
  verifyDeploymentEndpoints,
  workerOnlyProviders,
} from "vibestack/alchemy";

const appDir = path.resolve(import.meta.dirname, "apps/app");
const distDir = path.join(appDir, "dist");

const VerifyApp = Alchemy.Action(
  "VerifyApp",
  (input: { readonly url: string | undefined; readonly assetHash: string }) =>
    Effect.tryPromise(async () => {
      if (!input.url) throw new Error("Deployed worker did not return a URL");
      return verifyDeploymentEndpoints(
        input.url,
        [{ path: "/", expectedStatus: 200, bodyIncludes: ['id="root"'] }],
        { assetHash: input.assetHash },
      );
    }),
);

const providers = await workerOnlyProviders<Providers>({
  from: import.meta.url,
  includeCommands: true,
});

const state = await resolveAlchemyStateLayer<State>({
  from: import.meta.url,
  defaultPrefix: "alchemy/",
});

export default Alchemy.Stack(
  "VibestackApp",
  {
    providers,
    state,
  },
  Effect.gen(function* () {
    const ctx = yield* Alchemy.AlchemyContext;
    const stageName = yield* Alchemy.Stage;
    const stageTarget = resolveStage({ stage: stageName, cwd: import.meta.dirname });
    const customDomain = stageTarget.kind === "production" ? process.env.APP_DOMAIN : undefined;
    assertStageGuard(stageTarget, {
      domains: customDomain ? [customDomain] : [],
      productionDomains: process.env.APP_DOMAIN ? [process.env.APP_DOMAIN] : [],
    });

    const usePrebuilt = !ctx.dev && fs.existsSync(path.join(distDir, "index.html"));

    if (usePrebuilt) {
      const assets = hashAssetDirectory(distDir);
      const app = yield* Workers.Worker("App", {
        assets: {
          directory: assets.directory,
          hash: assets.hash,
          notFoundHandling: "single-page-application",
        },
        workersDev: true,
        ...(customDomain ? { domain: customDomain } : {}),
      }).pipe(Alchemy.AdoptPolicy.adopt(true));
      const receipt = yield* VerifyApp({ url: app.url, assetHash: assets.hash });
      return { url: app.url, stage: stageTarget.stage, assetHash: assets.hash, receipt };
    }

    const Website = yield* Effect.promise(() => import("@alchemy.run/cloudflare/Website"));
    const app = yield* Website.Vite("App", {
      rootDir: appDir,
      assets: { notFoundHandling: "single-page-application" },
      workersDev: true,
      ...(customDomain ? { domain: customDomain } : {}),
    }).pipe(Alchemy.AdoptPolicy.adopt(true));
    if (ctx.dev) {
      return { url: app.url, stage: stageTarget.stage };
    }
    const assetHash = fs.existsSync(path.join(distDir, "index.html"))
      ? hashAssetDirectory(distDir).hash
      : stageTarget.stage;
    const receipt = yield* VerifyApp({ url: app.url, assetHash });
    return { url: app.url, stage: stageTarget.stage, assetHash, receipt };
  }),
);
