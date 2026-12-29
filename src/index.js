const host = "github-proxy.deyaochen.com";
const service = "git-receive-pack";
const noStore = { "Cache-Control": "no-store" };

function error(status, message, headers = {}) {
  return new Response(message + "\n", { status, headers: { ...noStore, ...headers } });
}

export function destination(request) {
  const url = new URL(request.url);
  if (url.origin !== "https://" + host) return null;
  const match = /^\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9_.-]+)\/(info\/refs|git-receive-pack)$/.exec(url.pathname);
  if (!match || match[1].toLowerCase() !== "de0ch") return null;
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
  if (!target) return error(404, "Unknown push endpoint");
  const auth = request.headers.get("Authorization");
  if (!auth || !/^(Basic|Bearer) [a-zA-Z0-9._~+/-]+=*$/i.test(auth)) {
    return error(401, "GitHub credentials required", {
      "WWW-Authenticate": 'Basic realm="GitHub push"'
    });
  }

  const headers = new Headers({ Authorization: auth, "User-Agent": "git/github-proxy" });
  for (const name of ["Content-Type", "Content-Encoding", "Git-Protocol", "Accept"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const result = await upstream(target, {
      method: request.method, body: request.body, headers, redirect: "manual",
      cache: "no-store", duplex: "half", signal: request.signal
    });
    if (result.status >= 300 && result.status < 400) {
      return error(502, "GitHub redirected this request. Check the repository URL.");
    }
    const output = new Headers(noStore);
    for (const name of ["Content-Type", "WWW-Authenticate", "Retry-After"]) {
      const value = result.headers.get(name);
      if (value) output.set(name, value);
    }
    return new Response(result.body, { status: result.status, headers: output });
  } catch {
    return error(502, "GitHub unavailable");
  }
}

export default { fetch(request) { return proxy(request); } };
