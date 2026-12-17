# Unpacked Go RPC and the bandwidth limit

The [workloads](load.md#workloads) use the same client, server, synthetic data, deadline, authentication and validation as the [load test](load.md). The parent is [32426ef7](https://github.com/Hebilicious/acidcat/commit/32426ef7). Gate uses one segment per outgoing message on a stream. The server passes validated occurrences to the bounded delivery queue. It writes batches of flat records directly into the RPC message when their size fits the configured budget. It measures other batches in a temporary message and splits them if necessary.

## Reproduce

Use the Linux environment in [RPC under load](load.md#reproduce). The parent contains the same load driver. Build each commit with its own sources.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/rpc.XXXXXX")
git archive 32426ef7 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/parent" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/parent" > "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/results.jsonl"
go -C benchmarks/capnp test -v -run '^TestShipmentWireSizes$' .
```

## Payload size

The [encoding rules](https://capnproto.org/encoding.html#objects) give each object one parent. Repeated strings occupy separate storage. Each shipment uses 48 bytes for the shipment struct and 24 for its destination. The two names and the unique identifier use 32, 16 and 40 bytes including terminators and padding for the first 64 records. This gives 160 bytes per record and 10,240 bytes for the records alone.

At 20 Mbit/s, 2,500,000 bytes/s divided by 10,240 bytes gives an upper bound of 244.14 calls/s. RPC, TLS, TCP, requests and acknowledgements reduce this rate. Any implementation of this unpacked layout has the same limit for these data. A different layout or compression would change the comparison.

The generated codecs give these payload sizes including the list and root. They exclude the RPC envelope and network headers.

| Records | Unpacked bytes | Protobuf bytes |
| ---: | ---: | ---: |
| 1 | 192 | 115 |
| 64 | 10,272 | 7,414 |
| 1,024 | 171,264 | 119,722 |

## Measurements

Linux amd64, Intel Core Ultra 9 185H, Go 1.27.2, GOMAXPROCS=4. Each cell is the median of three shuffled rounds. The [183 run summaries](rpc-segments.jsonl) include all results. Run `python3 benchmarks/capnp/load.py --summary benchmarks/capnp/rpc-segments.jsonl` to regenerate the table. See the [metric definitions and limitations](load.md#results). Latencies are in microseconds. Each stream delivers 256 events.

Gate and Parent use unpacked Cap'n Proto. Connect and ConnectSession use uncompressed Protobuf. Gate checks the bearer once per session. Connect checks it on each request. ConnectSession checks it once per connection. The limited case includes two additional controls. GatePacked uses standard packing. ConnectGzip compresses responses with gzip. Keep these separate from the uncompressed comparison.

- At 20 Mbit/s the traffic per Gate call fell from 12,185 to 10,837 bytes. Throughput rose from 196 to 220 calls/s. Connect used 8,059 bytes and served 294 calls/s.
- With 64 workers and 64 records, Gate served 19,398 calls/s and Connect served 23,108. Gate used less CPU per call and had a slightly lower p99. With 32 workers and one record, Gate served 69,817 calls/s and Connect served 34,945.
- With batches of up to 32 events, Gate rose from 1,076 to 1,289 streams/s. Heap allocation fell from 481,787 to 418,110 bytes per stream. Connect sent fixed batches and reached 2,644 streams/s. It also led with single events.
- Gate used more heap than the parent for 1,024 records and several 64-record cases. Cold and cancellation throughput fell against the parent. Gate still completed more cancellations per second than Connect. Connect has no final-value control after cancellation.
- Host load varies. Small differences and extreme percentiles can change sign. These closed-loop tests use simulated network impairments on one host.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Parent | 19318 | 44 | 94 | 139 | 242 | 71 | 8413 | 128 | 640 |
| small | Gate | 19969 | 44 | 90 | 137 | 262 | 68 | 8233 | 123 | 639 |
| small | Connect | 11124 | 86 | 146 | 225 | 374 | 125 | 16162 | 167 | 575 |
| small | ConnectSession | 10910 | 88 | 146 | 227 | 382 | 128 | 16112 | 165 | 574 |
| list | Parent | 7888 | 112 | 196 | 256 | 412 | 162 | 25370 | 148 | 12081 |
| list | Gate | 8481 | 106 | 182 | 239 | 390 | 150 | 26473 | 131 | 10732 |
| list | Connect | 6929 | 136 | 231 | 330 | 545 | 218 | 42822 | 491 | 8053 |
| list | ConnectSession | 7204 | 130 | 218 | 333 | 538 | 208 | 42721 | 489 | 8052 |
| large | Parent | 1014 | 957 | 1263 | 1493 | 1851 | 1131 | 244493 | 218 | 194053 |
| large | Gate | 1030 | 926 | 1311 | 1511 | 1755 | 1106 | 263450 | 202 | 172664 |
| large | Connect | 1451 | 652 | 998 | 1133 | 1226 | 1043 | 402962 | 5311 | 121051 |
| large | ConnectSession | 1526 | 607 | 949 | 1121 | 1211 | 987 | 404364 | 5310 | 121053 |
| parallel | Parent | 67303 | 412 | 913 | 1353 | 2069 | 49 | 8985 | 124 | 591 |
| parallel | Gate | 69817 | 400 | 867 | 1262 | 1837 | 47 | 8816 | 119 | 588 |
| parallel | Connect | 34945 | 861 | 1519 | 1807 | 2122 | 85 | 16378 | 166 | 358 |
| parallel | ConnectSession | 36414 | 823 | 1498 | 1785 | 2119 | 81 | 16338 | 164 | 357 |
| busy | Parent | 18501 | 1707 | 2198 | 2628 | 3325 | 140 | 23961 | 148 | 12100 |
| busy | Gate | 18989 | 1725 | 2164 | 2548 | 3217 | 137 | 24235 | 132 | 10753 |
| busy | Connect | 20424 | 1555 | 2335 | 2734 | 3259 | 160 | 43521 | 490 | 7862 |
| busy | ConnectSession | 20901 | 1531 | 2311 | 2745 | 3444 | 157 | 43367 | 488 | 7861 |
| saturated | Parent | 17811 | 7230 | 8504 | 9235 | 10427 | 147 | 23665 | 148 | 12100 |
| saturated | Gate | 18792 | 6992 | 8173 | 8959 | 9844 | 138 | 24412 | 132 | 10754 |
| saturated | Connect | 22482 | 5623 | 8362 | 9476 | 10412 | 149 | 43882 | 490 | 7842 |
| saturated | ConnectSession | 23332 | 5441 | 8001 | 9351 | 10645 | 143 | 43738 | 488 | 7840 |
| cold | Parent | 584 | 1527 | 2887 | 3206 | 3510 | 1964 | 171394 | 1474 | 6657 |
| cold | Gate | 565 | 1545 | 2916 | 3144 | 3465 | 2034 | 170841 | 1457 | 6657 |
| cold | Connect | 593 | 1504 | 2864 | 3080 | 3355 | 1955 | 170379 | 1217 | 6000 |
| delay | Parent | 757 | 20187 | 20348 | 56371 | 78484 | 291 | 22874 | 149 | 12166 |
| delay | Gate | 759 | 20186 | 20324 | 54618 | 74960 | 284 | 22956 | 133 | 10820 |
| delay | Connect | 748 | 20512 | 20804 | 52171 | 69113 | 324 | 43421 | 492 | 7972 |
| delay | ConnectSession | 747 | 20523 | 20870 | 60037 | 68617 | 323 | 43450 | 490 | 7968 |
| loss | Parent | 3185 | 4248 | 8443 | 11679 | 15485 | 181 | 31717 | 149 | 12047 |
| loss | Gate | 3231 | 4235 | 8430 | 12578 | 14539 | 177 | 33641 | 129 | 10700 |
| loss | Connect | 2698 | 4533 | 11269 | 13137 | 14012 | 235 | 44160 | 492 | 7911 |
| loss | ConnectSession | 2769 | 4565 | 11108 | 12657 | 13964 | 241 | 44010 | 490 | 7908 |
| limited | Parent | 196 | 20451 | 20534 | 20604 | 20806 | 342 | 20841 | 150 | 12185 |
| limited | Gate | 220 | 18193 | 18279 | 18335 | 18425 | 328 | 20326 | 135 | 10837 |
| limited | GatePacked | 291 | 13764 | 13835 | 13898 | 17027 | 344 | 20797 | 135 | 8201 |
| limited | Connect | 294 | 13602 | 13718 | 16777 | 19796 | 378 | 43077 | 492 | 8059 |
| limited | ConnectSession | 294 | 13599 | 13721 | 16766 | 16908 | 368 | 43000 | 490 | 8057 |
| limited | ConnectGzip | 2503 | 1601 | 1679 | 1837 | 2264 | 277 | 46621 | 493 | 918 |
| stream1 | Parent | 291 | 2814 | 7903 | 11924 | 16277 | 10862 | 1876738 | 31525 | 186019 |
| stream1 | Gate | 307 | 2695 | 7257 | 11719 | 15874 | 10221 | 1759525 | 29918 | 186379 |
| stream1 | Connect | 524 | 2024 | 2441 | 2702 | 2927 | 3806 | 170314 | 4281 | 74032 |
| stream1 | ConnectSession | 499 | 2100 | 2576 | 2893 | 3261 | 4014 | 169692 | 4276 | 74031 |
| stream32 | Parent | 1076 | 866 | 1434 | 1932 | 2313 | 2145 | 481787 | 8528 | 91513 |
| stream32 | Gate | 1289 | 719 | 1227 | 1600 | 2174 | 1778 | 418110 | 8309 | 81300 |
| stream32 | Connect | 2644 | 373 | 580 | 753 | 963 | 815 | 147873 | 2879 | 47523 |
| stream32 | ConnectSession | 2724 | 355 | 582 | 699 | 807 | 792 | 147643 | 2874 | 47520 |
| finish | Parent | 10381 | 85 | 161 | 220 | 444 | 155 | 19325 | 311 | 1288 |
| finish | Gate | 10878 | 81 | 153 | 230 | 490 | 148 | 18980 | 298 | 1286 |
| cancel | Parent | 19098 | 44 | 90 | 147 | 264 | 67 | 7781 | 134 | 602 |
| cancel | Gate | 17743 | 50 | 93 | 146 | 266 | 72 | 7550 | 128 | 602 |
| cancel | Connect | 12637 | 75 | 124 | 184 | 333 | 99 | 13401 | 158 | 337 |
| cancel | ConnectSession | 12738 | 71 | 126 | 193 | 336 | 98 | 13354 | 156 | 336 |
| final | Parent | 7630 | 116 | 211 | 278 | 544 | 225 | 25138 | 405 | 1743 |
| final | Gate | 7632 | 119 | 212 | 281 | 484 | 225 | 24278 | 387 | 1750 |
| steady | Parent | 18495 | 3516 | 4254 | 5105 | 6883 | 141 | 20391 | 148 | 12131 |
| steady | Gate | 19398 | 3409 | 4009 | 4589 | 5931 | 134 | 19964 | 134 | 10785 |
| steady | Connect | 23108 | 2774 | 4081 | 4729 | 5529 | 143 | 43232 | 489 | 7850 |
| steady | ConnectSession | 23233 | 2749 | 4091 | 4757 | 5590 | 143 | 43155 | 487 | 7849 |
