import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { proxy, destination } from "../src/index.js";

const base = "https://github-proxy.deyaochen.com";
const discovery = "/DE0CH/example.git/info/refs?service=git-receive-pack";
const auth = "Basic " + Buffer.from("test:dummy").toString("base64");

test("only supported push paths reach GitHub", () => {
  for (const path of ["/", discovery + "&other=x", discovery.replace("receive", "upload"),
    discovery.replace("example", "%2f"), discovery.replace("example", ".."),
    "/DE0CH/example.git/git-receive-pack"]) {
    assert.equal(destination(new Request(base + path)), null);
  }
  assert.equal(destination(new Request("https://elsewhere.example" + discovery)), null);
  assert.equal(destination(new Request(base + discovery, { method: "POST" })), null);
});

test("forward GitHub challenge and prevent redirect or header leakage", async () => {
  const other = discovery.replace("DE0CH", "another");
  const challenge = await proxy(new Request(base + other), (url, options) => {
    assert.equal(url, "https://github.com" + other);
    assert.equal(options.headers.has("authorization"), false);
    return new Response(null, { status: 401, headers: { "WWW-Authenticate": 'Basic realm="GitHub"' } });
  });
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get("www-authenticate"), /^Basic/);
  const request = new Request(base + discovery, { headers: { Authorization: auth, Cookie: "unused",
    "CF-Access-Client-Id": "unused", "CF-Access-Client-Secret": "unused",
    "Cf-Access-Jwt-Assertion": "unused" } });
  const response = await proxy(request, (url, options) => {
    assert.equal(url, "https://github.com" + discovery);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.get("cookie"), null);
    for (const name of options.headers.keys()) assert.ok(!name.startsWith("cf-access-"));
    return Response.redirect("https://elsewhere.example");
  });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("location"), null);
  const denied = await proxy(request, () => new Response("denied", {
    status: 403, headers: { "Set-Cookie": "unused" }
  }));
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("set-cookie"), null);
});

test("real git push with chunked pack against a temporary Git backend", async t => {
  const cwd = await mkdtemp(tmpdir() + "/git-proxy-");
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = async (...args) => (await promisify(execFile)("git", args, {
    cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0", NO_PROXY: "127.0.0.1" }
  })).stdout.trim();
  await git("init", "-b", "test");
  await git("init", "--bare", "DE0CH/example.git");
  await writeFile(cwd + "/data", randomBytes(2 ** 20));
  await git("add", "data");
  await git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "test");
  let chunked = false;
  const server = createServer(async (req, res) => {
    const request = new Request(base + req.url, {
      method: req.method, headers: req.headers, duplex: "half",
      body: req.method === "POST" ? Readable.toWeb(req) : null
    });
    const response = await proxy(request, async (target, init) => {
      assert.equal(init.headers.get("authorization"), auth);
      const url = new URL(target);
      const body = Buffer.from(await new Response(init.body).arrayBuffer());
      if (req.headers["transfer-encoding"] === "chunked") chunked = true;
      const child = execFile("git", ["http-backend"], { cwd, encoding: "buffer", env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: cwd, GIT_HTTP_EXPORT_ALL: "1",
        REMOTE_USER: "test", REQUEST_METHOD: init.method, PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1), CONTENT_LENGTH: String(body.length),
        CONTENT_TYPE: init.headers.get("content-type") || ""
      } });
      const chunks = [];
      child.stdin.end(body);
      for await (const chunk of child.stdout) chunks.push(chunk);
      const out = Buffer.concat(chunks);
      const split = out.indexOf("\r\n\r\n");
      const type = /Content-Type: (.+)/i.exec(out.toString("ascii", 0, split))[1];
      return new Response(out.subarray(split + 4), { headers: { "Content-Type": type } });
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    Readable.fromWeb(response.body).pipe(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  await git("-c", "http.postBuffer=65536", "-c", "http.extraHeader=Authorization: " + auth,
    "push", "http://127.0.0.1:" + server.address().port + "/DE0CH/example.git", "test");
  assert.ok(chunked);
  assert.equal(await git("--git-dir=DE0CH/example.git", "rev-parse", "refs/heads/test"),
    await git("rev-parse", "HEAD"));
});

test("REST and GraphQL stay on api.github.com", () => {
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(destination(new Request(base + "/api/v3/repos/a/b/issues?labels=a%2Fb&page=2", { method })),
      "https://api.github.com/repos/a/b/issues?labels=a%2Fb&page=2");
  }
  assert.equal(destination(new Request(base + "/api/graphql", { method: "POST" })),
    "https://api.github.com/graphql");
  for (const path of ["/api/v3//other.example", "/api/v30", "/api/graphql"]) {
    assert.equal(destination(new Request(base + path)), null);
  }
});

test("API preserves payload, auth, pagination and limits without forwarding Access credentials", async () => {
  const payload = JSON.stringify({ title: "issue" });
  const req = new Request(base + "/api/v3/repos/a/b/issues", {
    method: "POST", body: payload, headers: {
      Authorization: "Bearer dummy", "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28", "CF-Access-Client-Secret": "unused", Cookie: "unused"
    }
  });
  const res = await proxy(req, async (url, init) => {
    assert.equal(url, "https://api.github.com/repos/a/b/issues");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.get("user-agent"), "DE0CH/github-proxy");
    assert.equal(await new Response(init.body).text(), payload);
    assert.equal(init.headers.get("authorization"), "Bearer dummy");
    assert.equal(init.headers.get("x-github-api-version"), "2022-11-28");
    assert.equal(init.headers.get("cookie"), null);
    assert.equal(init.headers.get("cf-access-client-secret"), null);
    return new Response(payload, { status: 201, headers: {
      "X-RateLimit-Remaining": "40", "Set-Cookie": "unused",
      Link: '<https://api.github.com/repos/a/b/issues?page=2>; rel="next"',
      Location: "https://api.github.com/repos/a/b/issues/1"
    } });
  });
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(res.headers.get("x-ratelimit-remaining"), "40");
  assert.equal(res.headers.get("link"), '<' + base + '/api/v3/repos/a/b/issues?page=2>; rel="next"');
  assert.equal(res.headers.get("location"), base + "/api/v3/repos/a/b/issues/1");
  assert.equal(await res.text(), payload);
});

test("conditional API requests pass through 304 but redirects remain blocked", async () => {
  const req = new Request(base + "/api/v3/repos/a/b", { headers: { "If-None-Match": '"tag"' } });
  const res = await proxy(req, (_, init) => {
    assert.equal(init.headers.get("if-none-match"), '"tag"');
    return new Response(null, { status: 304, headers: { ETag: '"tag"' } });
  });
  assert.equal(res.status, 304);
  assert.equal(res.headers.get("etag"), '"tag"');
  assert.equal((await proxy(req, () => Response.redirect("https://other.example"))).status, 502);
});
