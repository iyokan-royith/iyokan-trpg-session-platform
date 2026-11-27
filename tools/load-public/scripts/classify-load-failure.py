#!/usr/bin/env python3
"""Classify a dedicated load-test failure without conflating causes."""
import json
import re
import sys
from pathlib import Path

folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "measurements"
def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
state = read_json(folder / "container-state.json") or {}
client_rows = []
try:
    client_rows = [json.loads(x) for x in (folder / "client.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
except Exception:
    pass
server_rows = []
try:
    server_rows = [json.loads(x) for x in (folder / "server.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
except Exception:
    pass
console = ""
for name in ("client-console.log", "server-console.log", "server-errors.log"):
    try:
        console += "\n" + (folder / name).read_text(encoding="utf-8", errors="replace")
    except Exception:
        pass
errors = [r for r in client_rows if r.get("stage") == "failed"]
round_plan = next((r for r in client_rows if r.get("stage") == "image-validation" and "plannedTotalBytesPerRound" in r), {})
round_uploads = [r for r in client_rows if r.get("stage") == "round-upload-complete"]
expected_rounds = round_plan.get("rounds", 2)
expected_bytes = round_plan.get("plannedTotalBytesPerRound", 1073741824)
expected_images = round_plan.get("plannedImagesPerRound", round_uploads[0].get("uploadedImages", 120) if round_uploads else 120)
expected_rooms = round_plan.get("roomCountPerRound", 20)
round_destroys = [r for r in client_rows if r.get("stage") == "round-destroyed"]
post_destroy_health = [r for r in client_rows if r.get("stage") in ("post-destroy-30s-health", "post-destroy-health")]
client_error = str(errors[-1].get("error", "")) if errors else ""
client_exit = None
try:
    client_exit = int((folder / "client-exit-code.txt").read_text(encoding="utf-8").strip())
except Exception:
    pass
events = "\n".join(str(r.get("cgroupEvents", "")) for r in server_rows)
if state.get("OOMKilled") or re.search(r"oom_kill\s+[1-9]|oom_group_kill\s+[1-9]", events):
    category = "container-oom"
    cause = "Docker state or sampled memory.events reports an OOM kill."
elif re.search(r"=>\s*[45][0-9]{2}\s*:", client_error + "\n" + console):
    category = "http-rejection"
    cause = "Client received an HTTP 4xx/5xx response; status is present in the error text."
elif re.search(r"sharp|jpeg|webp|image decoder|padded image|body too short|unrepresentable", client_error, re.I):
    category = "image-generation-or-decode-failure"
    cause = "Image construction or decoder validation failed before/while uploading."
elif client_exit == 0 and len(round_uploads) == expected_rounds and len(round_destroys) == expected_rounds and len(post_destroy_health) == 1 and all(r.get("uploadedBytes") == expected_bytes and r.get("uploadedImages") == expected_images and r.get("uniqueHashCount") == expected_images for r in round_uploads) and all(r.get("roomsDestroyed") == expected_rooms and r.get("status") == 200 for r in round_destroys) and post_destroy_health[0].get("status") == 200 and post_destroy_health[0].get("totalUploadedBytes") == expected_bytes * expected_rounds and post_destroy_health[0].get("totalUploadedImages") == expected_images * expected_rounds and post_destroy_health[0].get("uniqueHashCount") == expected_images * expected_rounds:
    category = "success"
    cause = f"{expected_rounds} planned rounds completed at their planned payload, all rooms were destroyed, image hashes were unique, and final health returned 200."
elif not any(r.get("stage") == "ready" for r in server_rows):
    category = "server-startup-or-preload-failure"
    cause = "The server did not record ready; consult server-console.log and server.jsonl."
elif client_error:
    category = "client-or-transport-failure"
    cause = "Client failed without an observed HTTP rejection or OOM signal."
else:
    category = "incomplete-or-unknown"
    cause = "Evidence is insufficient to assign a more specific category."
result = {
    "schema": "trpg-load-failure-classification/v1",
    "category": category,
    "cause": cause,
    "clientExitCode": client_exit,
    "containerOOMKilled": state.get("OOMKilled"),
    "clientError": client_error or None,
    "lastCgroupEvents": server_rows[-1].get("cgroupEvents") if server_rows else None,
    "serverReadyObserved": any(r.get("stage") == "ready" for r in server_rows),
    "completedRoundUploads": len(round_uploads),
    "completedRoundDestructions": len(round_destroys),
    "postDestroyHealthObserved": len(post_destroy_health) == 1,
}
(folder / "failure-classification.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(result, ensure_ascii=False))
