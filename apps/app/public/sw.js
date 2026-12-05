(function () {
  const scope = globalThis;
  scope.addEventListener("install", () => {
    scope.skipWaiting();
  });
  scope.addEventListener("activate", (event) => {
    event.waitUntil(scope.clients.claim());
  });
})();
