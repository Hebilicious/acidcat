import json
import sys
from pathlib import Path

repo_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(repo_root / "packages" / "catalog" / "python"))

from acid_cat_catalog import Catalog, CatalogError


def build_catalog(spec: dict) -> str:
    catalog = Catalog(title=spec.get("title"), description=spec.get("description"))
    for target in spec.get("targets", []):
        catalog.target(
            target["name"],
            target["surfaces"],
            description=target.get("description"),
            options=target.get("options"),
        )
    for item in spec.get("types", []):
        catalog.type(item["name"], item["schema"])
    for cap in spec.get("capabilities", []):
        failures = None
        if cap.get("failures"):
            failures = {entry["tag"]: entry["schema"] for entry in cap["failures"]}
        catalog.capability(
            cap["id"],
            description=cap["description"],
            audience=cap.get("audience", []),
            input=cap.get("input"),
            output=cap.get("output"),
            failures=failures,
            read_only=True if cap.get("readOnly") is True else None,
            destructive=cap.get("destructive"),
            idempotent=cap.get("idempotent"),
            state=cap.get("state"),
        )
    for event in spec.get("events", []):
        catalog.event(
            event["id"],
            description=event["description"],
            audience=event.get("audience", []),
            input=event.get("input"),
            payload=event.get("payload"),
        )
    return catalog.render()


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        rendered = build_catalog(req["spec"])
        out = {"ok": True, "rendered": rendered}
    except CatalogError as err:
        out = {"ok": False, "error": str(err)}
    except Exception as err:
        out = {"ok": False, "error": f"unexpected: {type(err).__name__}: {err}"}
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()
