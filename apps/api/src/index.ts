import {
  API_DEFAULT_PORT,
  createApiApp,
  type ApiApp,
  type ApiEnvMap,
  type ApiHealthStatus,
  type CreateApiAppOptions,
} from "./app.ts";

let defaultApp: ApiApp | null = null;

function getDefaultApp(): ApiApp {
  if (!defaultApp) {
    defaultApp = createApiApp();
  }
  return defaultApp;
}

export function handleApiRequest(request: Request): Promise<Response> {
  return getDefaultApp().handle(request);
}

export {
  API_DEFAULT_PORT,
  createApiApp,
  type ApiApp,
  type ApiEnvMap,
  type ApiHealthStatus,
  type CreateApiAppOptions,
};
