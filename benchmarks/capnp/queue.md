# Go event queue

The client checks for a stopped sink and tries the buffered channel before it waits for space. A reader with a live context tries the same channel before it waits for data or cancellation. The channel still holds up to 256 events. The [ready queue benchmark](../../packages/core-go/capnpapi/queue_test.go) sends an empty occurrence and reads it immediately on one goroutine. This isolates the case where neither operation waits.

Three alternating runs per revision took 170.8–171.6 ns per event on [the parent](https://github.com/Hebilicious/acidcat/commit/bcc38c85) and 113.0–115.6 ns on the new client. Both used zero heap bytes and zero allocations per event.

## TLS results

The [60 runs](rpc-queue.jsonl) use stock capnproto-go on both revisions. The driver shuffles clients in each round. Each stream carries 256 synthetic events over persistent TLS 1.3 with a five-second deadline. The [method](buffers.md#method) checks complete values before timing and checks order, cursor, count, truncation and errors during timing. Gate authenticates once per session. Connect checks each request. ConnectSession checks the first request on a dedicated connection. The batch limit is 32 or one. Gate can send partial batches. Connect sends full batches.

Typed batch throughput was 1,939–2,013 streams/s against 1,732–2,031 on the parent. The p50 ranges were 432–451 and 441–536 µs. Single-event throughput was 313–362 against 343–380, with p50 of 2,195–2,561 and 2,147–2,299 µs. The median rose 2% for batches and fell 3% for single events. The ranges overlap. The isolated gain does not establish a general gain over TLS. Both Connect controls led on throughput, latency, CPU, heap and traffic. Typed Gate used fewer allocations at batch size 32.

Each cell is the median of seven rounds for batches or three for single events. Latencies are microseconds per stream. CPU, heap and allocations include both peers. TCP/IP bytes cover both directions. These are closed-loop runs on one host. Each round includes 1,000 streams, so p99.9 is sensitive to individual samples.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream1 | Parent | 375 | 2149 | 6397 | 10574 | 15466 | 8649 | 1678842 | 27793 | 184302 |
| stream1 | ParentTyped | 375 | 2154 | 6391 | 10392 | 14994 | 8581 | 1601768 | 25748 | 184828 |
| stream1 | Gate | 378 | 2156 | 6331 | 10508 | 14482 | 8587 | 1678828 | 27801 | 184667 |
| stream1 | Connect | 561 | 1678 | 2403 | 2786 | 3578 | 3525 | 170183 | 4280 | 74125 |
| stream1 | ConnectSession | 587 | 1440 | 2458 | 2701 | 3735 | 3311 | 169729 | 4275 | 74063 |
| stream1 | GateTyped | 362 | 2251 | 6113 | 10652 | 14974 | 8869 | 1602222 | 25805 | 184742 |
| stream32 | Parent | 1665 | 529 | 973 | 1364 | 1792 | 1279 | 319267 | 5175 | 80706 |
| stream32 | ParentTyped | 1937 | 453 | 826 | 1149 | 1487 | 1091 | 236997 | 2360 | 80575 |
| stream32 | Gate | 1733 | 490 | 947 | 1270 | 1610 | 1224 | 319386 | 5170 | 80669 |
| stream32 | Connect | 2990 | 292 | 535 | 694 | 816 | 708 | 147855 | 2879 | 47518 |
| stream32 | ConnectSession | 2984 | 284 | 538 | 701 | 887 | 701 | 147160 | 2874 | 47518 |
| stream32 | GateTyped | 1975 | 443 | 832 | 1209 | 1452 | 1077 | 237127 | 2360 | 80575 |

## Reproduce

Use the [Linux setup](load.md) from the repository root on the commit with this report. Copy the isolated benchmark to the parent for the comparison.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/queue.XXXXXX")
git archive bcc38c85 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
cp packages/core-go/capnpapi/queue_test.go "$work/packages/core-go/capnpapi/"
go -C "$work/packages/core-go" test -c -o "$work/before" ./capnpapi
go -C packages/core-go test -c -o "$work/after" ./capnpapi
for v in before after after before before after; do
  GOMAXPROCS=4 "$work/$v" -test.run '^$' -test.bench '^BenchmarkReadyEventQueue$' -test.benchtime=500ms
done
go -C "$work/benchmarks/capnp" test -c -o "$work/parent" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/parent" --typed-parent --cases stream32 --rounds 7 > "$work/results.jsonl"
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/parent" --typed-parent --cases stream1 --rounds 3 >> "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/results.jsonl"
```
