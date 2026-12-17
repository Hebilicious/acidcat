# Go record fields and a local reader experiment

The Go validator keeps the field plan for the first struct type in an atomic pointer. It stores plans for other types in a concurrent map. The record codec reads field descriptors by reference. These changes use stock capnproto-go.

The [experimental reader](testdata/reader/reader.go) adds two accessors to a temporary copy of capnproto-go. The [call site patch](testdata/reader/record.patch) uses them in a temporary copy of the Go core. Only the Reader rows use these changes. Normal builds and the Gate rows use the published dependency.

The reader handles same-segment byte lists and structs directly. It checks depth, pointer offsets, segment bounds and the traversal budget. Other pointers use the library path. The decoder checks UTF-8 and copies text as usual. The [differential test](testdata/reader/reader_test.go) compares text, struct values, errors and the remaining traversal budget with the original pointer reader.

## Reproduce

Use the [Linux load setup](load.md). From the repository root, use a clean checkout of the commit with this report. The commands copy source into a new temporary directory and leave the module cache unchanged.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/reader.XXXXXX")
mkdir "$work/base"
git archive b6bf653d packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work/base"
git archive HEAD packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/base/benchmarks/capnp" test -c -o "$work/parent" .
go -C benchmarks/capnp test -c -o "$work/stock" .
cp -R "$(go -C benchmarks/capnp list -m -f '{{.Dir}}' capnproto.org/go/capnp/v3)" "$work/capnp"
chmod u+w "$work/capnp"
cp benchmarks/capnp/testdata/reader/*.go "$work/capnp/"
(cd "$work" && git apply --unidiff-zero --no-index -p1 < benchmarks/capnp/testdata/reader/record.patch)
go -C "$work/benchmarks/capnp" mod edit -replace="capnproto.org/go/capnp/v3=$work/capnp"
go -C "$work/packages/core-go" mod edit -replace="capnproto.org/go/capnp/v3=$work/capnp"
go -C "$work/capnp" test -run '^FuzzReadTextBytes$' -fuzz '^FuzzReadTextBytes$' -fuzztime=10s -parallel=4 .
go -C "$work/packages/core-go" test -race ./capnpapi
go -C "$work/benchmarks/capnp" test -race -run 'Test(TrackingRecords|GateRecords)'
go -C "$work/benchmarks/capnp" test -c -o "$work/reader" .
python3 benchmarks/capnp/load.py "$work/stock" --reader "$work/reader" --parent "$work/parent" --typed-parent --rounds 7 --cases large list stream32 > "$work/runs.jsonl"
python3 benchmarks/capnp/load.py "$work/stock" --reader "$work/reader" --parent "$work/parent" --compression --rounds 5 --cases large > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/runs.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```

## Controls

Parent uses [b6bf653d](https://github.com/Hebilicious/acidcat/commit/b6bf653d). The [workload and checks](buffers.md#method) use the same synthetic values, persistent TLS 1.3, four Go processors and five-second deadlines for each revision. Gate and Reader authenticate at session setup. Connect verifies each request. ConnectSession verifies the first request on a dedicated connection. The driver shuffles client order in each round. Each cell gives the median. Latencies are in microseconds. CPU and allocations include both peers. TCP/IP bytes cover both directions.

## Uncompressed

In the [119 runs](rpc-fields.jsonl), Gate leads both Connect controls on 64 records. For 1,024 records, stock Gate still trails Connect. Reader leads both Connect controls in median throughput, p50, p95, p99, CPU, heap and allocation count. It sends more bytes and has a higher p99.9. Reader uses more heap than Gate.

Reader serves 1,452 to 1,825 large calls/s. Its p50 ranges from 534 to 628 µs and p99 from 878 to 1,218 µs. Connect serves 1,143 to 1,686 with p50 from 542 to 841 µs and p99 from 1,036 to 1,804 µs. The ranges overlap. These closed-loop runs on one host do not establish a consistent lead.

Connect leads on streams. The typed Gate client has lower median throughput than ParentTyped. ReaderTyped allocates fewer objects than Connect but uses more CPU and heap.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | Parent | 8801 | 99 | 185 | 247 | 504 | 144 | 27794 | 124 | 10730 |
| list | Reader | 9629 | 89 | 168 | 237 | 442 | 133 | 28802 | 124 | 10724 |
| list | Gate | 9100 | 96 | 178 | 272 | 604 | 139 | 27914 | 124 | 10728 |
| list | Connect | 7500 | 116 | 218 | 353 | 533 | 198 | 42813 | 491 | 8053 |
| list | ConnectSession | 7454 | 118 | 222 | 342 | 606 | 200 | 42762 | 489 | 8052 |
| large | Parent | 1204 | 778 | 1152 | 1290 | 1474 | 960 | 276942 | 128 | 172678 |
| large | Reader | 1525 | 605 | 971 | 1117 | 1497 | 775 | 299170 | 127 | 172670 |
| large | Gate | 1226 | 764 | 1172 | 1300 | 1516 | 942 | 278320 | 128 | 172679 |
| large | Connect | 1364 | 702 | 1062 | 1226 | 1462 | 1103 | 405239 | 5312 | 121049 |
| large | ConnectSession | 1362 | 706 | 1083 | 1299 | 1449 | 1101 | 405738 | 5310 | 121049 |
| stream32 | Parent | 1485 | 630 | 1078 | 1442 | 1906 | 1447 | 318793 | 5179 | 80772 |
| stream32 | ParentTyped | 1692 | 536 | 951 | 1285 | 1702 | 1262 | 236831 | 2372 | 80705 |
| stream32 | ReaderTyped | 1747 | 535 | 896 | 1236 | 1612 | 1235 | 236598 | 2369 | 80674 |
| stream32 | Gate | 1466 | 634 | 1113 | 1466 | 1973 | 1473 | 318586 | 5180 | 80782 |
| stream32 | Connect | 2498 | 383 | 647 | 858 | 1061 | 836 | 148003 | 2879 | 47505 |
| stream32 | ConnectSession | 2480 | 388 | 659 | 861 | 1090 | 852 | 147654 | 2875 | 47502 |
| stream32 | GateTyped | 1660 | 567 | 968 | 1240 | 1609 | 1302 | 236324 | 2370 | 80686 |

## Compression

The [55 runs](rpc-fields-compressed.jsonl) use five rounds and the [same compression settings](compression.md#modes). GateZstd and ReaderZstd lead both Connect gzip controls in median throughput for 1,024 records. Both Connect Zstandard controls have higher throughput than ReaderZstd. ReaderZstd sends fewer bytes and uses less CPU than both.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| large | ParentZstd | 937 | 1025 | 1445 | 1701 | 2016 | 1146 | 308242 | 128 | 1370 |
| large | ReaderZstd | 1093 | 860 | 1312 | 1468 | 1873 | 991 | 320996 | 128 | 1362 |
| large | Gate | 1213 | 764 | 1192 | 1352 | 1638 | 953 | 277985 | 128 | 172679 |
| large | GatePacked | 842 | 1120 | 1657 | 1868 | 2126 | 1310 | 260255 | 129 | 127697 |
| large | GateZstd | 940 | 1010 | 1505 | 1682 | 2130 | 1141 | 308691 | 128 | 1370 |
| large | Connect | 1354 | 713 | 1102 | 1257 | 1529 | 1103 | 403754 | 5311 | 121051 |
| large | ConnectSession | 1366 | 695 | 1066 | 1255 | 1569 | 1095 | 404339 | 5309 | 121045 |
| large | ConnectGzip | 863 | 1102 | 1625 | 1907 | 2186 | 1358 | 394000 | 5347 | 5385 |
| large | ConnectSessionGzip | 824 | 1124 | 1794 | 2192 | 2911 | 1412 | 393235 | 5345 | 5384 |
| large | ConnectZstd | 1122 | 849 | 1255 | 1534 | 2011 | 1049 | 500141 | 5302 | 4248 |
| large | ConnectSessionZstd | 1175 | 817 | 1204 | 1456 | 1838 | 1003 | 493182 | 5299 | 4247 |

## Validation alone

The stock validator checks a slice of 1,024 nested records in 25,127 to 25,375 ns per iteration. Parent takes 33,466 to 34,709 ns. Both allocate zero bytes in the timed loop. These measurements exclude RPC, encoding and transport. Use the same temporary directory as above.

```sh
cp packages/core-go/core_test.go "$work/base/packages/core-go/"
go -C "$work/base/packages/core-go" test -c -o "$work/base.test" .
go -C packages/core-go test -c -o "$work/stock.test" .
(
  cd packages/core-go
  for variant in base stock stock base base stock
  do
    GOMAXPROCS=4 "$work/$variant.test" -test.run '^$' -test.bench '^BenchmarkNestedResultValidation$' -test.benchtime 1s
  done
)
```
