"""生成 engine 等价对照夹具（用本机 Python 版 BridgeDeck 真实现跑出来）。

用法（在仓库根）：
    <python> tests/py-fixtures/gen.py <python 版 BridgeDeck 的 backend 目录>

backend 目录也可以用环境变量 BRIDGEDECK_PY_BACKEND 给，避免仓库里出现本机绝对路径。
输出：tests/fixtures/engine-expected.json（只有合成数据，不含个人数据/本机路径）
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

REPO = Path(__file__).resolve().parents[2]
backend_arg = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("BRIDGEDECK_PY_BACKEND", "")
if not backend_arg:
    raise SystemExit("请给出 Python 版 BridgeDeck 的 backend 目录（参数或 BRIDGEDECK_PY_BACKEND）")
BACKEND = Path(backend_arg).resolve()
if not (BACKEND / "bridgedeck" / "core" / "diff_engine.py").is_file():
    raise SystemExit(f"这个目录不像 BridgeDeck backend：{BACKEND}")
sys.path.insert(0, str(BACKEND))

from bridgedeck.core.diff_engine import diff_json, diff_missions  # noqa: E402
from bridgedeck.core.regression_guard import (  # noqa: E402
    compare_values,
    evaluate_project,
    parse_metric_path,
    resolve_metric_path,
)
from difflib import unified_diff  # noqa: E402


def dump(obj):
    if hasattr(obj, "model_dump"):
        return obj.model_dump()
    if isinstance(obj, list):
        return [dump(item) for item in obj]
    if isinstance(obj, dict):
        return {key: dump(value) for key, value in obj.items()}
    return obj


# ------------------------------------------------------------------ diff cases
DIFF_CASES = [
    ("flat-scalars", {"a": 1, "b": "x"}, {"a": 2, "b": "y"}),
    ("nested-numeric", {"headline": {"acc": 0.812, "loss": 1.5}}, {"headline": {"acc": 0.834, "loss": 1.5}}),
    ("added-removed", {"keep": 1, "gone": True}, {"keep": 1, "new": [1, 2]}),
    ("list-shape", {"arms": [{"k": 0.5}, {"k": 0.7}]}, {"arms": [{"k": 0.5}, {"k": 0.8}, {"k": 0.9}]}),
    ("type-change", {"v": 1}, {"v": "1"}),
    ("bool-vs-number", {"flag": True}, {"flag": 1}),
    ("null-vs-value", {"v": None}, {"v": 0}),
    ("int-vs-float-same", {"v": 1}, {"v": 1.0}),
    ("nested-lists", {"m": [[1, 2], [3, 4]]}, {"m": [[1, 2], [3, 5]]}),
    ("empty-to-object", {}, {"a": {"b": 1}}),
    ("truncate", {"a": 1, "b": 2, "c": 3}, {"a": 9, "b": 8, "c": 7}),
]

diff_cases = []
for name, left, right in DIFF_CASES:
    max_entries = 2 if name == "truncate" else 2000
    diff_cases.append({
        "name": name,
        "left": left,
        "right": right,
        "maxEntries": max_entries,
        "expected": dump(diff_json(left, right, max_entries)),
    })

# --------------------------------------------------------------- markdown diff
MD_CASES = [
    ("simple", ["# t", "a", "b", "c", "d"], ["# t", "a", "B", "c", "d"]),
    ("insert-delete", ["x", "y", "z"], ["x", "z", "w"]),
    ("far-apart", [f"line{i}" for i in range(1, 16)], [("CHANGED" if i == 3 else f"line{i}") for i in range(1, 16)]),
    ("empty-right", ["a", "b"], []),
    ("identical", ["a", "b"], ["a", "b"]),
    ("repeated-lines", ["a", "a", "a", "b"], ["a", "b", "a", "b"]),
]

md_cases = []
for name, a, b in MD_CASES:
    lines = list(unified_diff(a, b, fromfile="L.reply.md", tofile="R.reply.md", lineterm="", n=2))
    md_cases.append({"name": name, "a": a, "b": b, "fromFile": "L.reply.md", "toFile": "R.reply.md", "n": 2, "expected": lines})

# ---------------------------------------------------------------- metric paths
METRIC_PATHS = [
    "a", "a.b", "a.b[0].c", "headline.arms.K_seg.strict", "a[0][1]", "a[0].b[2].c",
    "", "  ", "a.", ".a", "a..b", "a[-1]", "a[x]", "a[1", "a]", "a.__dict__", "__class__",
    " a", "a ", "a b", "a[0]b", "a.b.",
]

# ------------------------------------------------------------------ comparisons
COMPARE_CASES = [
    (0.82, ">=", 0.8), (0.82, "<", 0.8), (2, "==", 2), (2, "!=", 3),
    (True, "==", True), (True, "!=", False), (True, ">=", True),
    ("pass", "==", "pass"), ("b", ">=", "a"), ("b", "<", "a"),
    (1, "==", "1"), (1, ">=", True), ([1], "==", [1]), (None, "==", None),
]

compare_cases = []
for actual, operator, threshold in COMPARE_CASES:
    entry = {"actual": actual, "operator": operator, "threshold": threshold}
    try:
        entry["expected"] = compare_values(actual, operator, threshold)
    except Exception as exc:  # noqa: BLE001 - 夹具要记录原始错误
        entry["error"] = f"{type(exc).__name__}: {exc}"
    entry["parse"] = parse_metric_path("a.b[0].c")
    compare_cases.append(entry)

# ------------------------------------------------------------ evaluate_project
RULES = [
    {"id": "r-acc", "project": "demo", "name": "准确率门槛", "metric_path": "headline.acc",
     "operator": ">=", "threshold": 0.8, "severity": "error", "enabled": True},
    {"id": "r-loss", "project": "demo", "name": "损失不升高", "metric_path": "headline.loss",
     "operator": "<=", "threshold": 2.0, "severity": "warning", "enabled": True},
    {"id": "r-missing", "project": "demo", "name": "缺失指标", "metric_path": "headline.extra",
     "operator": ">", "threshold": 0, "severity": "error", "enabled": True},
    {"id": "r-disabled", "project": "demo", "name": "停用规则", "metric_path": "headline.acc",
     "operator": ">=", "threshold": 0.99, "severity": "error", "enabled": False},
    {"id": "r-other", "project": "other", "name": "别的项目", "metric_path": "headline.acc",
     "operator": ">=", "threshold": 0.1, "severity": "error", "enabled": True},
]

MISSIONS = [
    ("m3", "demo", {"headline": {"acc": 0.84, "loss": 1.7, "extra": 1}}),
    ("m2", "demo", {"headline": {"acc": 0.79, "loss": 2.3}}),
    ("m1", "demo", {"headline": {"acc": 0.85, "loss": None}}),
    ("m0", "demo", {"other": {}}),
    ("mx", "other", {"headline": {"acc": 0.99}}),
]


class _Mission:
    def __init__(self, mid: str, project: str, payload: dict) -> None:
        self.id = mid
        self.project = project
        self.has_reply_json = True
        self.finished_at = "2026-12-07T00:00:00+00:00"
        self.detected_at = None
        self.created_at = self.finished_at
        self.payload = payload


class _Detail:
    def __init__(self, payload: dict) -> None:
        self.reply_json_data = payload


class _Indexer:
    def __init__(self, rows) -> None:
        self.rows = [_Mission(*row) for row in rows]

    def scan(self):
        return list(self.rows)

    def build_details(self, ids):
        wanted = set(ids)
        return {row.id: _Detail(row.payload) for row in self.rows if row.id in wanted}


report = evaluate_project(_Indexer(MISSIONS), "demo", 20, rules=RULES)

# --------------------------------------------------------------- mission diff
class _Ship:
    def __init__(self, payload: dict) -> None:
        self.reply_json_data = payload
        self.reply_md_content = "# 报告"

    def summary(self):
        return None


def _mission_diff():
    left = SimpleNamespace(id="m1", reply_json_data={"score": 1.0, "note": "a"}, reply_md_content="# 旧\n正文\n结尾",
                           summary=SimpleNamespace(summary="旧摘要"))
    right = SimpleNamespace(id="m2", reply_json_data={"score": 1.25, "tag": "b"}, reply_md_content="# 新\n正文\n结尾",
                            summary=SimpleNamespace(summary="新摘要"))
    indexer = SimpleNamespace(get_mission=lambda mid: {"m1": left, "m2": right}.get(mid))
    return dump(diff_missions(indexer, "m1", "m2"))


fixtures = {
    "pythonVersion": sys.version.split()[0],
    "diffJson": diff_cases,
    "unifiedDiff": md_cases,
    "parseMetricPath": [{"path": path, "expected": parse_metric_path(path)} for path in METRIC_PATHS],
    "resolveMetricPath": [
        {"data": {"a": {"b": [{"c": 7}]}}, "path": "a.b[0].c", "expected": list(resolve_metric_path({"a": {"b": [{"c": 7}]}}, "a.b[0].c"))},
        {"data": {"a": {}}, "path": "a.b", "expected": list(resolve_metric_path({"a": {}}, "a.b"))},
        {"data": {"x": 1}, "path": "__class__", "expected": list(resolve_metric_path({"x": 1}, "__class__"))},
    ],
    "compareValues": compare_cases,
    "evaluateProject": {
        "project": "demo",
        "limit": 20,
        "rules": RULES,
        "missions": [{"id": row[0], "project": row[1], "payload": row[2]} for row in MISSIONS],
        "expected": dump(report),
    },
    "diffMissions": _mission_diff(),
}

out = REPO / "tests" / "fixtures" / "engine-expected.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(fixtures, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"wrote {out} ({out.stat().st_size} bytes)")
