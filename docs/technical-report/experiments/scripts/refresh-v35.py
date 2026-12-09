"""Refresh affected functional evidence at the v3.5 implementation revision.

Run from any directory:
  python3 docs/technical-report/experiments/scripts/refresh-v35.py \
    --clock /absolute/clock --orderings /absolute/orderings

Requires clean pinned source checkouts, Node >=24, and the clock checkout's
locked Vitest dependencies. Writes to experiments/results/current by default
(or --out); reference evidence and both source checkouts remain unchanged.
"""
if not __debug__:
    raise SystemExit(
        "Validation requires assertions enabled; unset PYTHONOPTIMIZE and omit -O."
    )

from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
from fractions import Fraction

SCRIPTS_DIR = Path(__file__).resolve().parent
REPORT_ROOT = SCRIPTS_DIR.parent.parent
CLOCK_PIN = "82bd825ee63f9f72c7a0f692b3aab0563c77f481"
ORDERINGS_PIN = "625ed74e77a7a8bb56bd87fdca8a1590a1be3f64"


def digest(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def utc():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--clock", type=Path, required=True)
    p.add_argument("--orderings", type=Path, required=True)
    p.add_argument("--out", type=Path, default=REPORT_ROOT / "experiments" / "results" / "current")
    args = p.parse_args()
    clock, orderings = args.clock.resolve(), args.orderings.resolve()
    for repo, pin in ((clock, CLOCK_PIN), (orderings, ORDERINGS_PIN)):
        assert git(repo, "rev-parse", "HEAD") == pin, (repo, pin)
        assert not git(repo, "status", "--porcelain", "--untracked-files=no"), f"Tracked modifications in checkout: {repo}"
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    manifest = {
        "study": "v3.5 affected functional evidence refresh",
        "clockRevision": CLOCK_PIN,
        "clockTree": git(clock, "rev-parse", "HEAD^{tree}"),
        "orderingsRevision": ORDERINGS_PIN,
        "orderingsTree": git(orderings, "rev-parse", "HEAD^{tree}"),
        "startedUtc": utc(),
        "environment": json.loads(subprocess.check_output([
            "node", "-e", "console.log(JSON.stringify({node:process.version,v8:process.versions.v8,platform:process.platform,arch:process.arch}))"
        ], text=True)),
        "clockSourceSha256": {p.relative_to(clock).as_posix(): digest(p) for p in sorted((clock / "src").rglob("*.ts"))},
        "orderingsSourceSha256": {p.relative_to(orderings).as_posix(): digest(p) for p in sorted((orderings / "src").rglob("*.ts"))},
        "packageLockSha256": digest(clock / "package-lock.json"),
        "scriptsSha256": {},
        "commands": [],
        "productionSourceChanged": False,
        "notes": [
            "A scripts retain the prior methods and update only the enforced revision pin.",
            "S removes explicit observations after resume; duration registration retains its immediate-observe protocol.",
            "The report's canonical strengthened Experiment C consumer, runner and monitor are retained; the uploaded repository-runner evidence is separately attributed.",
            "No performance benchmark, browser run or full mutation run is performed by this refresh.",
        ],
    }
    for name in ["refresh-v35.py", "current-a-source-coupling.mjs", "current-a-signed-zero-witness.mjs", "current-observation-protocol.spec.ts", "d-host-plans.mjs"]:
        manifest["scriptsSha256"]["experiments/scripts/" + name] = digest(SCRIPTS_DIR / name)

    def save():
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

    def run(command, log, cwd=REPORT_ROOT, env=None):
        target = out / log
        target.parent.mkdir(parents=True, exist_ok=True)
        item = {"command": list(map(str, command)), "cwd": str(cwd), "startedUtc": utc(), "log": log}
        print("RUN", item["command"], flush=True)
        with target.open("w") as f:
            r = subprocess.run(command, cwd=cwd, env=env, stdout=f, stderr=subprocess.STDOUT)
        item.update(exitCode=r.returncode, endedUtc=utc())
        manifest["commands"].append(item)
        save()
        if r.returncode:
            raise RuntimeError(f"Command failed ({r.returncode}); inspect {target}")

    run(["node", SCRIPTS_DIR / "current-a-source-coupling.mjs", clock, out / "A"], "A/run.log")
    run(["node", SCRIPTS_DIR / "current-a-signed-zero-witness.mjs", clock, out / "A/signed-zero-witness.json"], "A/signed-zero.log")
    embedded = json.loads((out / "A/independent-embeddings.json").read_text())
    for row in embedded:
        ratio = Fraction.from_float(float(row["number"])) * (1 << 1074)
        assert ratio.denominator == 1 and ratio.numerator == int(row["units"]), row
    manifest["independentEmbeddingCheck"] = {"method": "Python Fraction.from_float times 2**1074", "checked": len(embedded), "mismatches": 0}
    save()
    run(["node", SCRIPTS_DIR / "d-host-plans.mjs", clock, out / "D/host-plans.json"], "D/run.log")

    dependencies = clock / "node_modules"
    assert (dependencies / "vitest/vitest.mjs").exists(), "Install the pinned clock dependencies first"
    for part in ["conformance", "S", "C"]:
        (out / part).mkdir(exist_ok=True)
    run(["node", "--expose-gc", dependencies / "vitest/vitest.mjs", "run", "--project", "node", "--pool", "threads",
         "tests/conformance.spec.ts", "tests/deadline-clock/conformance.spec.ts", "tests/exact-clock/exact-contract.spec.ts",
         "--reporter=json", "--outputFile=" + str(out / "conformance/results.json")], "conformance/run.log", cwd=clock)

    with tempfile.TemporaryDirectory(prefix="apack-v35-refresh-") as tmp:
        stage = Path(tmp)
        shutil.copytree(clock / "src", stage / "src")
        shutil.copytree(clock / "tests", stage / "tests")
        for name in ["package.json", "vitest.config.ts"]:
            shutil.copyfile(clock / name, stage / name)
        (stage / "node_modules").symlink_to(dependencies.resolve(), target_is_directory=True)
        spec = SCRIPTS_DIR / "current-observation-protocol.spec.ts"
        shutil.copyfile(spec, stage / "tests/current-observation-protocol.spec.ts")
        run(["node", "--expose-gc", dependencies / "vitest/vitest.mjs", "run", "--project", "node", "--pool", "threads",
             "tests/current-observation-protocol.spec.ts", "--reporter=json", "--outputFile=" + str(out / "S/results.json")], "S/run.log", cwd=stage)
        manifest["observationStudy"] = {
            "historiesPerProfile": 600, "historyProfileExecutions": 1200,
            "seedRange": [1, 600], "choiceActionsPerHistory": 14,
            "profiles": ["deadline-clock", "exact-clock"],
            "explicitCheckpoints": "Immediate observe after duration registration; no extra observation appended to resume.",
            "callbacks": "Record observations; no registration, cancellation or lifecycle changes.",
            "limitations": "Deterministic generated finite histories, not exhaustive; cancellation and arbitrary reentry excluded.",
            "result": "Both wrapper tests passed, completing all 1200 histories.",
        }
        experiment = stage / "docs/technical-report/experiments/experiment-c"
        experiment.mkdir(parents=True)
        inputs = {}
        for source in sorted((REPORT_ROOT / "experiments/experiment-c").iterdir()):
            if source.is_file() and source.suffix in (".ts", ".mjs", ".json"):
                shutil.copyfile(source, experiment / source.name)
                inputs[source.relative_to(REPORT_ROOT).as_posix()] = digest(source)
        env = os.environ.copy()
        env["APACK_CLOCK_ROOT"] = str(clock)
        env["APACK_ORDERINGS_PATH"] = str(orderings / "src/index.ts")
        env["APACK_EXPERIMENT_C_OUT"] = str(out / "C/evidence.json")
        run(["node", "run-experiment-c.ts"], "C/runner.log", cwd=experiment, env=env)
        run(["node", "--test", "experiment-c.spec.ts"], "C/tests.log", cwd=experiment, env=env)
        manifest["experimentC"] = {"canonicalInputsSha256": inputs, "evidenceSha256": digest(out / "C/evidence.json"), "clockRevision": CLOCK_PIN, "orderingsRevision": ORDERINGS_PIN}

    for repo in (clock, orderings):
        assert not git(repo, "status", "--porcelain", "--untracked-files=no"), f"Tracked modifications after run: {repo}"
    manifest["completedUtc"] = utc()
    manifest["result"] = "All refreshed functional studies passed."
    save()
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
