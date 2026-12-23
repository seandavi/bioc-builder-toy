import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { holdUntil, isLost, isNewer, jobVerdict, judgeRun, percentile, queuedAt, stageCells, stagesOf, whyBuild, type GithubJob, type Job } from "../src/decide.ts";

const githubJob = (over: Partial<GithubJob>): GithubJob => ({
  id: 1, run_id: 1, run_attempt: 1, name: "build / linux-release-x86_64", status: "completed", conclusion: "success",
  started_at: "2026-12-21T10:00:00Z", completed_at: "2026-12-21T10:05:00Z", steps: [], ...over,
});
const job = (name: string, over: Partial<Job> = {}): Job => ({
  name, run_attempt: 1, status: "completed", conclusion: "success", queued_at: 400, started_at: 1000, completed_at: 2000, lost: 0, verdict: null, ...over,
});

test("rule: a new commit or a new epoch, and nothing else", () => {
  assert.equal(whyBuild({ sha: "a", epoch: 1 }, { sha: "a", epoch: 1 }), null);
  assert.equal(whyBuild({ sha: "b", epoch: 1 }, { sha: "a", epoch: 1 }), "commit");
  assert.equal(whyBuild({ sha: "a", epoch: 2 }, { sha: "a", epoch: 1 }), "epoch");
  assert.equal(whyBuild({ sha: "b", epoch: 2 }, { sha: "a", epoch: 1 }), "commit");
});

test("events only move a run forward; a re-run starts over", () => {
  const at = (run_attempt: number, status: string) => ({ run_attempt, status });
  assert.equal(isNewer(at(1, "in_progress"), at(1, "queued")), true);
  assert.equal(isNewer(at(1, "queued"), at(1, "in_progress")), false);
  assert.equal(isNewer(at(1, "in_progress"), at(1, "completed")), false);
  assert.equal(isNewer(at(1, "completed"), at(1, "completed")), false);
  assert.equal(isNewer(at(2, "queued"), at(1, "completed")), true);
  assert.equal(isNewer(at(1, "completed"), at(2, "queued")), false);
});

const real = (run: number) => (JSON.parse(readFileSync(new URL("fixtures/jobs.json", import.meta.url), "utf8")) as GithubJob[]).filter((j) => j.run_id === run);

test("job names of real runs, and of skipped jobs, map to stages", () => {
  const release = Object.fromEntries(real(50939841189).map((j) => [j.name, stagesOf(j.name).join()]));
  assert.deepEqual(release, {
    resolve: "", "build / source": "source", "build / linux-release-x86_64": "linux-x86_64", "build / linux-release-arm64": "linux-arm64",
    "build / windows-release-x86_64": "windows", "build / windows-release-arm64": "windows",
    "build / macos-release-x86_64": "macos", "build / macos-release-arm64": "macos", "build / bioc-checks": "bioccheck",
    "docker / docker-RELEASE_3_24-x86_64": "container", "docker / docker-RELEASE_3_24-arm64": "container", summary: "", push: "",
  });
  const devel = Object.fromEntries(real(50939836469).map((j) => [j.name, stagesOf(j.name).join()]));
  assert.equal(devel["build / macos-${{ inputs.r }}-${{ matrix.arch }}"], "macos");
  assert.equal(devel["build / linux-devel-x86_64"], "linux-x86_64");
  assert.deepEqual(stagesOf("build / linux-${{ inputs.r }}-${{ matrix.arch }}"), ["linux-x86_64", "linux-arm64"]);
  assert.deepEqual(stagesOf("docker"), ["container"]);
  assert.equal(stagesOf("build").length, 6);
  assert.deepEqual([stagesOf("test"), stagesOf("my build / source")], [[], []]);
});

test("a real devel run: macOS and Linux arm64 are not built, verdicts are shown", () => {
  const cells = stageCells(real(50939836469).map((j) => job(j.name, { conclusion: j.conclusion, verdict: jobVerdict(j) })), false);
  assert.deepEqual(cells.map((c) => [c.stage, c.state, c.verdict]), [
    ["source", "passed", "OK"], ["linux-x86_64", "passed", "NOTE"], ["linux-arm64", "none", null], ["windows", "passed", "NOTE"],
    ["macos", "none", null], ["bioccheck", "passed", "WARNING"], ["container", "passed", "OK"]]);
});

test("a lost machine is told from a package's error", () => {
  const step = (name: string, conclusion: string | null) => ({ name, conclusion });
  assert.equal(isLost(githubJob({ conclusion: "failure", steps: [step("R CMD check", "failure")] })), false);
  assert.equal(isLost(githubJob({ conclusion: "failure", steps: [step("R CMD check", null)] })), true, "runner lost mid-step");
  assert.equal(isLost(githubJob({ conclusion: "failure", steps: [] })), true, "never got a runner");
  assert.equal(isLost(githubJob({ conclusion: "failure", steps: [step("Initialize containers", "failure")] })), true);
  assert.equal(isLost(githubJob({ conclusion: "cancelled" })), true);
  assert.equal(isLost(githubJob({ conclusion: "cancelled", completed_at: "2026-12-21T11:30:00Z" })), false, "its own time limit");
  assert.equal(isLost(githubJob({ conclusion: "success" })), false);
  assert.equal(jobVerdict(githubJob({ steps: [step("Conclude: linux-release-x86_64: 4.6.2: NOTE: 17255499729", "success")] })), "NOTE");
});

test("judging a run", () => {
  const source = "build / source";
  const linux = "build / linux-devel-x86_64";
  const windows = "build / windows-devel-x86_64";
  const bioccheck = "build / bioc-checks";
  const bad = { conclusion: "failure" };
  assert.equal(judgeRun("success", []), "passed");
  assert.equal(judgeRun("failure", [job(source), job(linux, bad)]), "failed");
  assert.equal(judgeRun("failure", [job(source), job(linux, { ...bad, lost: 1 })]), "infrastructure", "a lost Linux runner");
  assert.equal(judgeRun("failure", [job(source), job(windows, { ...bad, lost: 1 })]), "infrastructure");
  assert.equal(judgeRun("failure", [job(source, bad), job(linux, { ...bad, lost: 1 })]), "failed", "a real error counts for more than a lost machine");
  assert.equal(judgeRun("startup_failure", []), "infrastructure");
  assert.equal(judgeRun("cancelled", [job(source, { conclusion: "cancelled", lost: 1 })]), "infrastructure");
  assert.equal(judgeRun("failure", [job("resolve", bad)]), "infrastructure");
  assert.equal(judgeRun("failure", [job(source), job("summary", { ...bad, lost: 1 })]), "failed", "delivery is not a reason to rebuild");
  assert.equal(judgeRun("failure", [job(linux, { ...bad, lost: 1 }), job(linux, { ...bad, run_attempt: 2 })]), "failed", "the latest attempt counts");
  assert.equal(judgeRun("failure", [job(source), job(linux), job(bioccheck, bad)]), "passed", "BiocCheck is advisory");
  assert.equal(judgeRun("failure", [job(source), job(linux), job(bioccheck, { ...bad, lost: 1 })]), "passed", "also when its machine was lost");
  assert.equal(judgeRun("failure", [job(source), job(linux, bad), job(bioccheck, bad)]), "failed");
  assert.equal(judgeRun("failure", [job(source), job(linux, { ...bad, lost: 1 }), job(bioccheck, bad)]), "infrastructure");
  assert.equal(judgeRun("cancelled", [job(source), job(bioccheck, { conclusion: "cancelled", lost: 1 })]), "infrastructure", "a cancelled run did not pass");
  for (const conclusion of ["cancelled", "stale", "startup_failure"]) assert.equal(judgeRun(conclusion, [job(source), job(bioccheck, bad)]), "infrastructure", `BiocCheck excuses only a failure, not ${conclusion}`);
});

test("cells: the worst job shows, and stages that will not run say so", () => {
  const states = (jobs: Job[], done = false) => Object.fromEntries(stageCells(jobs, done).map((c) => [c.stage, c.state]));
  assert.equal(states([]).source, "waiting");
  const pure = states([job("build / source"), job("build / windows-devel-x86_64"),
    job("build / linux-devel-x86_64", { status: "in_progress", conclusion: null, completed_at: null })]);
  assert.equal(pure.source, "passed");
  assert.equal(pure["linux-x86_64"], "running");
  assert.equal(pure["linux-arm64"], "none");
  assert.equal(pure.container, "waiting");
  assert.equal(states([], true).macos, "none");
  assert.equal(states([job("build / windows-release-x86_64", { conclusion: "failure" }), job("build / windows-release-arm64", { status: "queued", conclusion: null })]).windows, "failed");
  assert.equal(states([job("build / bioc-checks", { conclusion: "failure" })]).bioccheck, "advice");
  const skipped = { conclusion: "skipped" };
  const stopped = states([job("build / source", { conclusion: "failure" }), job("build / linux-${{ inputs.r }}-${{ matrix.arch }}", skipped), job("docker", skipped)]);
  assert.deepEqual([stopped.source, stopped["linux-x86_64"], stopped["linux-arm64"], stopped.container], ["failed", "none", "none", "none"]);
});

test("when a job was queued: its creation, whatever started_at says before it has a runner", () => {
  const created_at = "2026-12-21T09:58:00Z";
  const at = Date.parse(created_at);
  assert.equal(queuedAt(githubJob({ created_at })), at);
  assert.equal(queuedAt(githubJob({ created_at, status: "queued", started_at: "2026-12-21T09:57:59Z" })), at);
  assert.equal(queuedAt(githubJob({ created_at, status: "queued", started_at: null })), at);
  assert.equal(queuedAt(githubJob({})), null);
  // Real times of run 50990974575, attempt 2: a job that "re-run failed jobs" did not repeat.
  assert.equal(queuedAt(githubJob({ created_at: "2026-12-22T07:46:50Z", started_at: "2026-12-22T06:35:01Z" })), null);
});

test("cells: the longest wait of the jobs that have started", () => {
  const waited = (...jobs: Partial<Job>[]) => stageCells(jobs.map((j, i) => job(`build / macos-devel-${i}`, j)), false).find((c) => c.stage === "macos")!.waited;
  assert.equal(waited({}, { queued_at: 100 }), 900);
  assert.equal(waited({}, { status: "queued", conclusion: null, queued_at: 0 }), 600, "still waiting, and its started_at means nothing");
  assert.equal(waited({ queued_at: null }), null);
  assert.equal(waited({ conclusion: "skipped", queued_at: 1000 }), null);
});

test("percentiles", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 90), 4);
});

test("how long GitHub wants to be left alone", () => {
  const until = (status: number, headers: Record<string, string>) => holdUntil({ status, headers: new Headers(headers) }, 1_000_000);
  assert.equal(until(200, { "x-ratelimit-remaining": "12", "x-ratelimit-reset": "2000" }), null);
  assert.equal(until(403, {}), null);
  assert.equal(until(403, { "retry-after": "60" }), 1_060_000);
  assert.equal(until(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000" }), 2_000_000);
  assert.equal(until(429, {}), 1_060_000);
  assert.equal(until(403, { "retry-after": "999999999" }), 1_000_000 + 24 * 3600_000, "a day at most");
});
