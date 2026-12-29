const host = "github-proxy.deyaochen.com";
const service = "git-receive-pack";
const noStore = { "Cache-Control": "no-store" };
const api = "https://api.github.com";
const rest = "/api/v3";
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function error(status, message, headers = {}) {
  return new Response(message + "\n", { status, headers: { ...noStore, ...headers } });
}

export function destination(request) {
  const url = new URL(request.url);
  if (url.origin !== "https://" + host) return null;
  if (url.pathname === "/api/graphql") {
    return request.method === "POST" ? api + "/graphql" + url.search : null;
  }
  if (url.pathname === rest || url.pathname.startsWith(rest + "/")) {
    const path = url.pathname.slice(rest.length) || "/";
    if (!methods.has(request.method) || path.startsWith("//")) return null;
    return api + path + url.search;
  }
  const match = /^\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9_.-]+)\/(info\/refs|git-receive-pack)$/.exec(url.pathname);
  if (!match) return null;
  const repo = match[2].replace(/\.git$/, "");
  if (!repo || repo === "." || repo === "..") return null;

  if (match[3] === "info/refs") {
    if (request.method !== "GET" || url.search !== "?service=" + service) return null;
  } else if (request.method !== "POST" || url.search ||
             request.headers.get("content-type") !== "application/x-git-receive-pack-request") {
    return null;
  }
  return "https://github.com" + url.pathname + url.search;
}

export async function proxy(request, upstream = fetch) {
  const target = destination(request);
  if (!target) return error(404, "Unknown GitHub endpoint");
  const isApi = target.startsWith(api + "/");
  const headers = new Headers({ "User-Agent": isApi ? "DE0CH/github-proxy" : "git/github-proxy" });
  const allowed = ["Authorization", "Content-Type", "Content-Encoding", "Accept"];
  if (isApi) allowed.push("X-GitHub-Api-Version", "If-None-Match", "If-Modified-Since", "If-Match", "Range");
  else allowed.push("Git-Protocol");
  for (const name of allowed) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const result = await upstream(target, {
      method: request.method, body: request.body, headers, redirect: "manual",
      cache: "no-store", duplex: "half", signal: request.signal
    });
    if (result.status >= 300 && result.status < 400 && result.status !== 304) {
      return error(502, "GitHub redirected this request. Use the canonical URL or download directly.");
    }
    const output = new Headers(noStore);
    for (const name of ["Content-Type", "WWW-Authenticate", "Retry-After"]) {
      const value = result.headers.get(name);
      if (value) output.set(name, value);
    }
    if (isApi) {
      const metadata = new Set(["etag", "last-modified", "content-range", "content-disposition",
        "x-github-request-id", "x-github-api-version-selected", "x-accepted-github-permissions",
        "x-oauth-scopes", "x-accepted-oauth-scopes", "deprecation", "sunset"]);
      for (const [key, value] of result.headers) {
        if (metadata.has(key) || key.startsWith("x-ratelimit-")) output.set(key, value);
      }
      for (const name of ["Link", "Location"]) {
        const value = result.headers.get(name);
        if (value) output.set(name, value.replaceAll(api + "/", "https://" + host + rest + "/"));
      }
      output.set("X-Content-Type-Options", "nosniff");
      output.set("Content-Security-Policy", "default-src 'none'; sandbox");
    }
    return new Response(result.body, { status: result.status, headers: output });
  } catch {
    return error(502, "GitHub unavailable");
  }
}

export default { fetch(request) { return proxy(request); } };
