"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const branch = "refs/heads/vps-releases";
const repository = "Killex-Game/Heroes-of-Ether";
const sourceKeys = ["server", "client", "packaging"];
function observation(input) {
  if (typeof input.deployment !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input.deployment))
    throw Error("Invalid deployment name");
  const record = { deployment: input.deployment };
  for (const key of sourceKeys) {
    if (typeof input[key] !== "string" || !/^[a-f0-9]{40}$/.test(input[key])) throw Error("Invalid source commit: " + key);
    record[key] = input[key];
  }
  return record;
}
function recordRelease(repo, readLive, publish) {
  const git = (args, input) => execFileSync("git", args, { cwd: repo, input, encoding: "utf8", windowsHide: true }).trim();
  const lookup = ref => git(["ls-remote", "--refs", "origin", ref]).split(/\s/)[0];
  const previous = lookup(branch);
  git(["fetch", "--quiet", "--no-tags", "origin", "refs/heads/main", ...(previous ? [branch] : [])]);
  const main = git(["rev-parse", "FETCH_HEAD"]); // The first explicit fetch ref is main.
  const current = observation(readLive());
  for (const id of new Set(sourceKeys.map(key => current[key]))) {
    git(["merge-base", "--is-ancestor", id, main]);
  }
  const prefix = { repository, ...current };
  if (previous) {
    const prior = JSON.parse(git(["show", previous + ":release.json"]));
    if (prior.repository !== repository || prior.schema !== 1) throw Error("Unexpected release ledger");
    if (JSON.stringify(observation(prior)) === JSON.stringify(current))
      return { state: "recorded", commit: previous, ...prefix };
  }
  if (!publish) return { state: "pending", ...prefix };
  if (JSON.stringify(observation(readLive())) !== JSON.stringify(current)) throw Error("Deployment changed; retry after verification");
  const data = JSON.stringify({ schema: 1, ...prefix, verifiedAt: new Date().toISOString() }, null, 2) + "\n";
  const blob = git(["hash-object", "-w", "--stdin"], data);
  const tree = git(["mktree"], "100644 blob " + blob + "\trelease.json\n");
  const commit = git(["commit-tree", tree, ...(previous ? ["-p", previous] : []), "-m",
    "Record verified VPS release " + current.deployment + " (" + current.client.slice(0, 8) + ")"]);
  // Non-fast-forwards fail: overlapping publications must reread the latest receipt.
  git(["push", "--porcelain", "origin", commit + ":" + branch]);
  if (lookup(branch) !== commit) throw Error("Remote release receipt changed; reread before retrying");
  return { state: "published", commit, ...prefix };
}

if (require.main === module) {
  try {
    const mode = process.argv[2];
    if (!["--status", "--publish"].includes(mode) || process.argv.length !== 3)
      throw Error("Usage: node operations/scripts/record-vps-release.cjs --status|--publish");
    const repo = path.resolve(__dirname, "../..");
    const localGit = (...args) => execFileSync("git", args, { cwd:repo, encoding:"utf8", windowsHide:true }).trim();
    for (const url of [localGit("remote","get-url","origin"),localGit("remote","get-url","--push","origin")])
      if (!["https://github.com/" + repository + ".git", "git@github.com:" + repository + ".git"].includes(url))
        throw Error("Unexpected GitHub repository");
    const common = path.dirname(localGit("rev-parse","--path-format=absolute","--git-common-dir"));
    const remote = path.join(common, "operations/remote");
    if (!fs.existsSync(path.join(remote, "host-key.json"))) throw Error("Missing pinned VPS host key");
    const readLive = () => JSON.parse(execFileSync(process.execPath, [
      path.join(remote, "ssh.cjs"), "exec", path.join(repo, "operations/remote/read-live-release.sh")
    ], {cwd:common, encoding:"utf8", timeout:45000, windowsHide:true}));
    console.log(JSON.stringify(recordRelease(repo, readLive, mode === "--publish"), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {recordRelease};
