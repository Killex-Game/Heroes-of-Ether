"use strict";
const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { isIP } = require("node:net");
const { verifyRequest } = require("../../../src/server/platform/launch.js");
const origin = "https://heroesether.ru";
const limit = 12288;
const pool = new https.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8, timeout: 15000 });

// One verified launch, one request to the only process that owns the world.
// Never forward cookies, client-supplied forwarding headers or an arbitrary URL.
function openSession(body, address, signal) {
  return new Promise((resolve, reject) => {
    const upstream = https.request({
      hostname: "195.208.123.221", servername: "heroesether.ru", rejectUnauthorized: true,
      agent: pool, path: "/api/platform/session", method: "POST", signal,
      headers: { Host: "heroesether.ru", Origin: origin, "X-Real-IP": address,
        "Content-Type": "application/json", "Content-Length": body.length }
    }, incoming => {
      const chunks = [];
      let bytes = 0;
      incoming.on("error", reject);
      incoming.on("data", chunk => {
        if ((bytes += chunk.length) > 65536) incoming.destroy(new Error("SESSION_RESPONSE_TOO_LARGE"));
        else chunks.push(chunk);
      });
      incoming.on("end", () => {
        if (!incoming.complete || !/^application\/json\b/i.test(incoming.headers["content-type"] || ""))
          return reject(new Error("SESSION_UNAVAILABLE"));
        resolve({ status: incoming.statusCode, body: Buffer.concat(chunks), retry: incoming.headers["retry-after"] });
      });
    });
    upstream.on("error", reject);
    upstream.end(body);
  });
}

function createGateway(config, issue = openSession) {
  return http.createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 4096 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    function fail(status, code) {
      res.writeHead(status);
      res.end(JSON.stringify({ error: code }));
    }
    if (req.method !== "POST" || req.url !== "/api/platform/session") return fail(404, "NOT_FOUND");
    const address = req.headers["x-real-ip"];
    if (req.headers.origin !== origin || !address || !isIP(address)) return fail(403, "ORIGIN");
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return fail(415, "JSON");
    let body, input;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > limit) return fail(413, "SIZE");
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
      input = JSON.parse(body);
    } catch { return fail(400, "JSON"); }
    if (!verifyRequest(input?.launch, config)) return fail(401, "LAUNCH_REJECTED");
    try {
      const result = await issue(body, address, AbortSignal.timeout(10500));
      if (result.retry && /^\d{1,5}$/.test(result.retry)) res.setHeader("Retry-After", result.retry);
      res.writeHead(result.status);
      res.end(result.body);
    } catch { fail(503, "SESSION_UNAVAILABLE"); }
  });
}

if (require.main === module) {
  const appSecret = fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "vk-app"), "utf8");
  const policy = require("../../../config/social-entry.json");
  if (policy.enabled === false || appSecret.length < 8 || appSecret.length > 512 || !policy.vkAppId || !policy.okAppId)
    throw Error("PLATFORM_CONFIGURATION");
  const server = createGateway({ vkAppId: policy.vkAppId, okAppId: policy.okAppId, appSecret });
  server.listen(3138, "127.0.0.1");
  process.on("SIGTERM", () => server.close(() => pool.destroy()));
}
module.exports = { createGateway };
