import assert from "node:assert/strict";
import { test } from "node:test";
import { isLost, isNewer, jobVerdict, judgeRun, percentile, stageCells, stageOf, whyBuild, type GithubJob, type Job } from "../src/decide.ts";

const githubJob = (over: Partial<GithubJob>): GithubJob => ({
  id: 1, run_id: 1, run_attempt: 1, name: "build / R-release for Linux", status: "completed", conclusion: "success",
  started_at: "2026-12-21T10:00:00Z", completed_at: "2026-12-21T10:05:00Z", steps: [], ...over,
});
const job = (name: string, over: Partial<Job> = {}): Job => ({
  name, run_attempt: 1, status: "completed", conclusion: "success", started_at: 1000, completed_at: 2000, lost: 0, verdict: null, ...over,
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

test("job names of build-package.yml map to stages", () => {
  const stages = {
    resolve: "resolve", "build / Source pkg and vignettes": "source", "build / R-devel for Linux": "linux-x86_64",
    "build / R-release for Linux arm64": "linux-arm64", "build / R-devel for Windows x86_64": "windows",
    "build / R-release for MacOS arm64": "macos", "build / R-release for Wasm": "wasm", "build / Bioconductor Checks": "bioccheck",
    "docker / bioconductor_docker:RELEASE_3_24 arm64": "container", summary: null, "build / Build rOpenSci docs": null,
  };
  for (const [name, stage] of Object.entries(stages)) assert.equal(stageOf(name), stage, name);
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
  const source = "build / Source pkg and vignettes";
  const linux = "build / R-release for Linux";
  const bad = { conclusion: "failure" };
  assert.equal(judgeRun("success", []), "passed");
  assert.equal(judgeRun("failure", [job(source), job(linux, bad)]), "failed");
  assert.equal(judgeRun("failure", [job(source), job(linux, { ...bad, lost: 1 })]), "infrastructure");
  assert.equal(judgeRun("failure", [job(source, bad), job(linux, { ...bad, lost: 1 })]), "failed", "a real error is not retried");
  assert.equal(judgeRun("startup_failure", []), "infrastructure");
  assert.equal(judgeRun("cancelled", [job(source, { conclusion: "cancelled", lost: 1 })]), "infrastructure");
  assert.equal(judgeRun("failure", [job("resolve", bad)]), "infrastructure");
  assert.equal(judgeRun("failure", [job(source), job("summary", { ...bad, lost: 1 })]), "failed", "delivery is not a reason to rebuild");
  assert.equal(judgeRun("failure", [job(linux, { ...bad, lost: 1 }), job(linux, { ...bad, run_attempt: 2 })]), "failed", "the latest attempt counts");
});

test("cells: the worst job shows, and stages that will not run say so", () => {
  const states = (jobs: Job[], done = false) => Object.fromEntries(stageCells(jobs, done).map((c) => [c.stage, c.state]));
  assert.equal(states([]).source, "waiting");
  const pure = states([job("build / Source pkg and vignettes"), job("build / R-release for Linux"),
    job("build / R-devel for Linux", { status: "in_progress", conclusion: null, completed_at: null })]);
  assert.equal(pure.source, "passed");
  assert.equal(pure["linux-x86_64"], "running");
  assert.equal(pure["linux-arm64"], "none");
  assert.equal(pure.container, "waiting");
  assert.equal(states([], true).macos, "none");
  assert.equal(states([job("build / R-devel for Windows", { conclusion: "failure" }), job("build / R-release for Windows", { status: "queued", conclusion: null })]).windows, "failed");
  assert.equal(states([job("build / R-${{ matrix.r }} for Wasm", { conclusion: "skipped" })]).wasm, "none");
});

test("percentiles", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 90), 4);
});
