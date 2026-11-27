import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const config = JSON.parse(readFileSync("release-sources.json", "utf8"));
if (!/^[0-9a-f]{40}$/.test(config.exhumeRevision)) throw new Error("Pin a full Exhume commit.");
const root = resolve("../exhume");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
if (git("rev-parse", "HEAD") !== config.exhumeRevision) throw new Error("Exhume revision differs from release-sources.json.");
if (execFileSync("git", ["submodule", "status", "--recursive"], { cwd: root, encoding: "utf8" }).split("\n").some(line => line && line[0] !== " ")) {
  throw new Error("Exhume gitlinks are uninitialized or drifting.");
}
const dirty = git("status", "--porcelain");
if (process.argv.includes("--release") && dirty) throw new Error("Release sources contain local changes. Commit and pin the fixes before building release assets.");
console.log(JSON.stringify({ exhumeRevision: config.exhumeRevision, localChanges: Boolean(dirty) }, null, 2));
