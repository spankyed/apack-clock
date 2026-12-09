"""Run the canonical Experiment C without editing either source checkout."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

SCRIPTS_DIR = Path(__file__).resolve().parent
REPORT_ROOT = SCRIPTS_DIR.parent.parent
CLOCK_PIN = "eaf482aba9478f06b5d1dfe776031f4682aa3807"
ORDERINGS_PIN = "625ed74e77a7a8bb56bd87fdca8a1590a1be3f64"


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clock", type=Path, required=True)
    parser.add_argument("--orderings", type=Path, required=True)
    parser.add_argument("--clock-pin", default=CLOCK_PIN, help="Expected apack-clock commit SHA (default: original A-F pin eaf482a).")
    parser.add_argument("--out", type=Path, default=REPORT_ROOT / "experiments" / "results" / "experiment-c")
    args = parser.parse_args()
    clock, orderings = args.clock.resolve(), args.orderings.resolve()
    for repo, expected in ((clock, args.clock_pin), (orderings, ORDERINGS_PIN)):
        actual = git(repo, "rev-parse", "HEAD")
        if actual != expected:
            raise SystemExit(f"Expected {expected} in {repo}, found {actual}")
        if git(repo, "status", "--porcelain", "--untracked-files=no"):
            raise SystemExit(f"Tracked source changes in {repo}; use a clean pinned checkout.")

    canonical = REPORT_ROOT / "experiments" / "experiment-c"
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="apack-experiment-c-") as tmp:
        stage = Path(tmp)
        shutil.copytree(clock / "src", stage / "src", copy_function=shutil.copyfile)
        shutil.copyfile(clock / "package.json", stage / "package.json")
        experiment = stage / "docs" / "technical-report" / "experiments" / "experiment-c"
        experiment.mkdir(parents=True)
        inputs = {}
        for source in sorted(canonical.iterdir()):
            if source.is_file() and source.suffix in (".ts", ".mjs", ".json"):
                shutil.copyfile(source, experiment / source.name)
                inputs[source.relative_to(REPORT_ROOT).as_posix()] = digest(source)

        environment = os.environ.copy()
        environment["APACK_CLOCK_ROOT"] = str(clock)
        environment["APACK_ORDERINGS_PATH"] = str(orderings / "src" / "index.ts")
        environment["APACK_EXPERIMENT_C_OUT"] = str(output / "evidence.json")
        manifest = {
            "clockRevision": args.clock_pin,
            "clockTree": git(clock, "rev-parse", "HEAD^{tree}"),
            "orderingsRevision": ORDERINGS_PIN,
            "orderingsTree": git(orderings, "rev-parse", "HEAD^{tree}"),
            "startedUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "node": subprocess.check_output(["node", "--version"], text=True).strip(),
            "experimentFilesSha256": inputs,
            "clockSourceFilesSha256": {
                p.relative_to(clock).as_posix(): digest(p)
                for p in sorted((clock / "src").rglob("*.ts"))
            },
            "orderingsEntrySha256": digest(orderings / "src" / "index.ts"),
            "commands": [],
            "trackedSourcesChanged": False,
        }
        for command, logname in (
            (["node", "run-experiment-c.ts"], "runner.log"),
            (["node", "--test", "experiment-c.spec.ts"], "tests.log"),
        ):
            with (output / logname).open("w") as log:
                result = subprocess.run(command, cwd=experiment, env=environment,
                                        stdout=log, stderr=subprocess.STDOUT)
            manifest["commands"].append({"command": command, "exitCode": result.returncode,
                                        "log": logname})
            if result.returncode:
                (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
                raise SystemExit(f"Experiment C failed; see {output / logname}")
    for repo in (clock, orderings):
        if git(repo, "status", "--porcelain", "--untracked-files=no"):
            raise SystemExit(f"Tracked source state changed during execution: {repo}")
    manifest["completedUtc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    manifest["evidenceSha256"] = digest(output / "evidence.json")
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Experiment C completed. Results: {output / 'evidence.json'}")
    print(f"Source and command manifest: {output / 'manifest.json'}")


if __name__ == "__main__":
    main()
