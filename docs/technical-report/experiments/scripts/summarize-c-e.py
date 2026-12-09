"""Check final C/E evidence and regenerate their compact result summaries."""
if not __debug__:
    raise SystemExit(
        "Validation requires assertions enabled; unset PYTHONOPTIMIZE and omit -O."
    )

from pathlib import Path
import argparse
import hashlib
import json

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--root",
    type=Path,
    default=Path(__file__).resolve().parents[1] / "results",
    help="Root directory containing evidence/C/evidence.json and evidence/E/transfer-results.json (e.g. unpacked report-v3.5 archive or experiments/results).",
)
parser.add_argument(
    "--check",
    action="store_true",
    help="Read-only verification mode: assert invariants and verify existing summary JSON files without writing.",
)
ARGS = parser.parse_args()
ROOT = ARGS.root.resolve()


def read(path):
    return json.loads((ROOT / path).read_text())


def write(path, value):
    if ARGS.check:
        assert read(path) == value, f"Recorded {path} differs from recomputed summary"
        return
    (ROOT / path).write_text(json.dumps(value, indent=2) + "\n")


c = read("evidence/C/evidence.json")
families = {
    "o1ReplyVsTimeout": 8,
    "o2AbortVsRetryVsTimeout": 22,
    "o5HostClosureRaces": 22,
    "o6PowerSuspendRaces": 60,
}
summaries = {}
for name, count in families.items():
    family = c["orderings"][name]
    assert family["orderings"] == len(family["runs"]) == count
    assert family["complete"] is True
    assert family["configuration"] == {"reduce": False, "limit": 50000}
    for run in family["runs"]:
        assert run["check"]["ok"] and run["check"]["violations"] == []
        assert run["cleanup"]["ok"] and run["cleanup"]["violations"] == []
        terminal, rest = run["cleanup"]["atSettlement"], run["cleanup"]["atRest"]
        assert terminal["waiting"] == rest["waiting"] == 0
        assert terminal["pendingSleeps"] == rest["pendingSleeps"] == 0
        assert terminal["activeMs"] == rest["activeMs"]
        assert terminal["wallMs"] == rest["wallMs"]
    summaries[name] = {
        "schedules": count, "complete": True, "configuration": family["configuration"],
        "outcomes": family["outcomes"], "monitorFailures": 0, "cleanupFailures": 0,
    }
assert c["orderings"]["summary"]["positiveSchedules"] == sum(families.values()) == 112
assert c["oracleCalibration"]["total"] == c["oracleCalibration"]["rejected"] == 6
assert c["consumerControls"]["total"] == 15
assert c["crossProfile"]["identicalAcrossAllThreeProfiles"] is True
assert len(c["crossProfile"]["profiles"]) == 3
assert all(len(cases) == 5 for cases in c["crossProfile"]["profiles"].values())
assert c["wallDeadline"]["identicalAcrossDeadlineProfiles"] is True
assert len(c["wallDeadline"]["profiles"]) == 2
assert all(len(cases) == 3 for cases in c["wallDeadline"]["profiles"].values())
replay = c["orderings"]["o3DeterministicReplay"]
assert replay["originalMatchesReplay1"] and replay["originalMatchesReplay2"]
assert replay["twoReplaysIdentical"]
summary = {
    "runtime": c["runtime"], "positiveFamilies": summaries,
    "totalPositiveSchedules": 112, "controlledProfileExecutions": 15,
    "wallExtensionExecutions": 6, "focusedConsumerControls": 15,
    "monitorCalibration": {"total": 6, "rejected": 6},
    "passingReplay": {key: replay[key] for key in (
        "choices", "outcome", "originalMatchesReplay1", "originalMatchesReplay2",
        "twoReplaysIdentical")},
    "resourceScope": c["orderings"]["summary"]["resourceChecks"],
    "evidenceSha256": hashlib.sha256((ROOT / "evidence/C/evidence.json").read_bytes()).hexdigest(),
}
write("evidence/C/summary.json", summary)

e = read("evidence/E/transfer-results.json")
assert e["pins"]["clock"] == c["runtime"]["apackClockCommit"]
assert e["pins"]["orderings"] == c["runtime"]["apackOrderingsCommit"]
assert len(e["runs"]) == 128
for run in e["runs"]:
    assert len(run["observed"]) == 5
    for observed in run["observed"].values():
        assert observed["trace"] == run["expected"]
        assert observed["remaining"] == 0
write("evidence/E/summary-v3.1.json", {
    "pins": e["pins"], "programs": 128, "environmentExecutions": 640,
    "coverage": e["coverage"], "allTracesAgree": True,
    "allFinalLogicalTimerCountsZero": True, "scope": e["scope"],
    "descriptorSha256": e["descriptorSha256"], "scriptSha256": e["scriptSha256"],
    "evidenceSha256": hashlib.sha256((ROOT / "evidence/E/transfer-results.json").read_bytes()).hexdigest(),
})
print("C: 112 modeled schedules, 15 controlled executions, 6 wall executions; all checks pass.")
print("E: 128 programs across 5 environments; all compared traces and cleanup checks pass.")
