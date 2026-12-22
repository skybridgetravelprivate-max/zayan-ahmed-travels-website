"use strict";

// CI-built frontend for localhost browser acceptance; never a deployment bundle.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const source = path.join(root, ".next", "standalone");
const target = path.join(root, ".next", "browser-review");
const required = path.join(root, ".next", "required-server-files.json");
const revision = process.env.REVIEW_SOURCE_SHA;
if (!/^[a-f0-9]{40}$/.test(revision || "")) throw new Error("A reviewed Git source revision is required");
if (fs.existsSync(target)) throw new Error("Browser review output already exists");
for (const file of [required, path.join(source, ".next", "BUILD_ID"), path.join(source, "node_modules", "next", "package.json")]) {
  if (!fs.existsSync(file)) throw new Error("Missing accepted frontend build: " + file);
}
const safe = file => {
  const name = path.basename(file);
  return !name.startsWith(".env") && !/\.(sqlite|dump|pem|key)$/i.test(name);
};
fs.mkdirSync(target, { recursive: true });
for (const entry of [".next", "node_modules", "public", "package.json", "backend/packages/config"]) {
  if (fs.existsSync(path.join(source, entry))) fs.cpSync(path.join(source, entry), path.join(target, entry), { recursive: true, dereference: true, filter: safe });
}
fs.copyFileSync(required, path.join(target, ".next", "required-server-files.json"));
fs.writeFileSync(path.join(target, "review-build.json"), JSON.stringify({
  kind: "FRONTEND_ONLY_SYNTHETIC_API", sourceHead: revision, ciCommit: process.env.GITHUB_SHA || null,
  buildId: fs.readFileSync(path.join(target, ".next", "BUILD_ID"), "utf8").trim(),
}, null, 2) + "\n");
fs.writeFileSync(path.join(target, "server.js"), `"use strict";
const config = require("./.next/required-server-files.json").config;
for (const name of ["API_URL", "CRM_API_URL"]) {
  const url = new URL(process.env[name] || "invalid");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.username || url.password) throw new Error("Browser review requires localhost synthetic API only");
}
const port = Number(process.env.PORT || "3066");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid local review port");
process.env.NODE_ENV = "production";
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
process.chdir(__dirname);
require("next");
const { startServer } = require("next/dist/server/lib/start-server");
startServer({ dir: __dirname, isDev: false, config, hostname: "127.0.0.1", port, allowRetry: false }).catch(error => { console.error(error); process.exit(1); });
`);
console.log("Prepared frontend-only browser review for " + revision + "; localhost synthetic API required.");
