export const API_DEFAULT_PORT = 4325;

export function handleApiRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/health" && request.method === "GET") {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          ok: true,
          service: "bolt-vivari-cloud-api",
          port: API_DEFAULT_PORT,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        },
      ),
    );
  }
  return Promise.resolve(
    new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    }),
  );
}
