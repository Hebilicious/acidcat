"""Run the Linux shipment benchmark in isolated network namespaces."""

import argparse
from collections import defaultdict
import json
import os
from pathlib import Path
import random
import subprocess
import sys
from statistics import median

COMPRESSION_CLIENTS = (
    "Gate", "GatePacked", "GateZstd", "GateZstdStream", "Connect", "ConnectSession",
    "ConnectGzip", "ConnectSessionGzip", "ConnectZstd", "ConnectSessionZstd",
    "ConnectRawLitZstd", "ConnectSessionRawLitZstd",
)

TYPED_CLIENTS = ("GateTyped", "GateTypedPacked", "GateTypedZstd", "GateTypedZstdStream")

CASES = {
    "small": (1, 1, 10000, "", {}),
    "list": (64, 1, 5000, "", {}),
    "large": (1024, 1, 1000, "", {}),
    "parallel": (1, 32, 20000, "", {}),
    "busy": (64, 32, 16000, "", {}),
    "saturated": (64, 128, 16000, "", {}),
    "cold": (1, 1, 1000, "", {"Cold": True}),
    "delay": (64, 16, 1024, "delay 10ms", {}),
    "loss": (64, 16, 1024, "delay 2ms loss 0.5%", {}),
    "limited": (64, 4, 1000, "rate 20mbit", {}),
    "stream1": (256, 1, 1000, "", {"Batch": 1}),
    "stream32": (256, 1, 1000, "", {"Batch": 32}),
    "stream128": (256, 1, 1000, "", {"Batch": 128}),
    "finish": (1, 1, 5000, "", {"Finish": True}),
    "cancel": (1, 1, 5000, "", {"Cancel": True}),
    "final": (1, 1, 5000, "", {"Finish": True, "Cancel": True}),
    "steady": (64, 64, 100000, "", {}),
}


def run(binary, name, client, seed):
    records, workers, count, netem, options = CASES[name]
    config = dict(Client=client, Records=records, Workers=workers, Count=count, **options)
    stream = "Batch" in options
    command = [
        "unshare", "-Urn", "sh", "-ec",
        """ip link set lo up
        if [ "$#" -gt 1 ]; then
            binary=$1
            shift
            ip link set lo mtu 1500
            tc qdisc add dev lo root netem "$@"
            set -- "$binary"
        fi
        exec "$1" -test.run "$LOAD_TEST" -test.timeout 2m""",
        "load", binary,
    ]
    if netem:
        command.extend([*netem.split(), "seed", str(seed)])
    env = dict(os.environ, GOMAXPROCS="4")
    env["LOAD_TEST"] = "^TestTrackingLoad$" if stream else "^TestShipmentLoad$"
    env["TRACKING_LOAD" if stream else "SHIPMENT_LOAD"] = json.dumps(config)
    result = subprocess.run(command, cwd=Path(__file__).parent, env=env,
                            stdout=subprocess.PIPE, text=True)
    if result.returncode:
        sys.exit(f"{name} {client} failed\n{result.stdout}")
    row, = [json.loads(line[5:]) for line in result.stdout.splitlines()
            if line.startswith("LOAD ")]
    return row


def summarize(path):
    groups = defaultdict(list)
    for line in path.read_text().splitlines():
        row = json.loads(line)
        groups[row["case"], row["client"]].append(row)
    fields = ["ops_s", "p50_us", "p95_us", "p99_us", "p999_us", "cpu_us",
              "heap_B", "allocs", "lo_B"]
    print("| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |")
    print("| --- | --- |" + " ---: |" * len(fields))
    controls = [name + variant for name in ("Parent", "Reader", "Ack", "Delivery", "BaseDelivery")
                for variant in ("", "Zstd", "Typed", "TypedZstd")]
    for name in CASES:
        for client in (*controls, *COMPRESSION_CLIENTS, *TYPED_CLIENTS):
            runs = groups.get((name, client))
            if runs:
                cells = [str(round(median(r[k] for r in runs))) for k in fields]
                print("| " + " | ".join([name, client, *cells]) + " |")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", nargs="?", type=Path)
    parser.add_argument("--summary", type=Path)
    parser.add_argument("--compression", action="store_true")
    parser.add_argument("--parent", type=Path)
    parser.add_argument("--delivery", type=Path, help="test binary with the experimental delivery path")
    parser.add_argument("--base-delivery", type=Path, help="parent binary with the same experimental delivery patch")
    parser.add_argument("--acks", type=Path, help="test binary with experimental stream acknowledgements")
    parser.add_argument("--reader", type=Path, help="test binary with the experimental text reader")
    parser.add_argument("--typed-parent", action="store_true", help="include typed streams from a parent with SubscribeAs")
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--cases", nargs="+", choices=CASES)
    args = parser.parse_args()
    if args.summary:
        return summarize(args.summary)
    if args.typed_parent and not args.parent:
        parser.error("--typed-parent requires --parent")
    if not args.binary or args.rounds < 1:
        parser.error("supply a test binary and a positive number of rounds")
    if args.compression:
        supported = ["small", "list", "large", "steady", "limited", "cold", "stream1", "stream32", "stream128"]
        if args.cases is None:
            args.cases = supported
        elif not set(args.cases) <= set(supported):
            parser.error("unsupported compression workload")
    rng = random.Random(221)
    for n in range(args.rounds):
        for name in args.cases or CASES:
            clients = ["Gate"]
            if args.parent:
                clients.append("Parent")
            if name not in ("cold", "finish", "final"):
                clients.extend(["Connect", "ConnectSession"])
            elif name == "cold":
                clients.append("Connect")
            if name == "limited":
                clients.extend(["GatePacked", "ConnectGzip"])
            if args.compression:
                clients = list(COMPRESSION_CLIENTS)
                if args.parent:
                    clients.append("ParentZstd")
            if "Batch" in CASES[name][4]:
                clients.extend(TYPED_CLIENTS if args.compression else ["GateTyped"])
                if args.typed_parent:
                    clients.append("ParentTypedZstd" if args.compression else "ParentTyped")
            variants = (("Reader", args.reader), ("Ack", args.acks), ("Delivery", args.delivery),
                        ("BaseDelivery", args.base_delivery))
            for prefix, path in variants:
                if path:
                    mode = "Typed" if "Batch" in CASES[name][4] else ""
                    clients.append(prefix + mode + ("Zstd" if args.compression else ""))
            rng.shuffle(clients)
            for label in clients:
                binary, client = args.binary, label
                for prefix, path in (("Parent", args.parent), *variants):
                    if label.startswith(prefix):
                        binary, client = path, "Gate" + label.removeprefix(prefix)
                        break
                row = run(binary.resolve(), name, client, 221 + n)
                print(json.dumps(dict(case=name, client=label, round=n+1, **row)), flush=True)


if __name__ == "__main__":
    main()
