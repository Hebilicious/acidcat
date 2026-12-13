# Short Zstandard frames in Go

A Zstandard block can store literal bytes directly or compress them with a Huffman table. Building that table takes time. For unpacked messages from 512 bytes through 16 KiB, the Go encoder uses `WithNoEntropyCompression(true)` to store literals directly. Matches still use Zstandard compression. Larger messages retain the default encoder. Each encoder starts on first use. A process that uses both sizes can retain two encoder pools. Messages below 512 bytes, the word predictor, checksums and decoder limits are unchanged. See [framing](../../spec/surfaces/capnp.md#zstandard-framing).

The Connect controls include gzip, default Zstandard and Zstandard with the same literal setting (`RawLitZstd`). The last control uses that setting at all sizes. Connect compresses responses. Gate considers each message in either direction. Both use the default Zstandard speed. Gate authenticates once per session. Connect checks the bearer on each request. ConnectSession checks the first request on a dedicated connection.

## Method

The [stream](batches.md#method) has 256 events with a batch limit of 32. The [list](load.md#method) has 64 shipment records. Each process measures 1,000 streams or 5,000 calls over warm TLS 1.3 with a five-second deadline. Both peers share four Go processors. Gate validates its catalog payloads. The Connect stream checks IDs, payload presence and status on prebuilt messages. Gate can send partial batches. Connect sends full batches. Both check complete values before timing. The timed stream checks order, cursors, truncation, count and errors.

Parent and BaseDelivery use [6d1a7973](https://github.com/Hebilicious/acidcat/commit/6d1a7973). Parent and Gate use the published Go dependency. BaseDelivery and Delivery use the [local patch](delivery.md). Typed streams return Go payload structs. Other Gate streams return maps. Each table shows medians over five shuffled rounds on one Linux host. Throughput counts complete operations per second. Latency and CPU are in microseconds per operation. CPU, allocated heap and allocation count cover both peers. TCP/IP bytes include both directions. Each run uses a closed loop. Small differences and rare percentiles can move with host load.

## [Default CPU placement](rpc-literals.jsonl)

For the list, stock GateZstd rose from 6,080 to 7,150 calls/s. CPU fell from 202 to 175 µs. Traffic rose from 831 to 844 bytes and heap allocation rose from 25,833 to 26,639 bytes. The fastest compressed Connect control reached 6,075 calls/s.

Stock typed Zstandard rose from 1,546 to 1,718 streams/s. Both gzip controls trailed it. All four Connect Zstandard controls beat it. With the local patch, throughput rose from 1,908 to 2,011. Its p99 rose from 988 to 1,035 µs. It used less heap and fewer allocations than the compressed Connect controls, but over twice the wire bytes of Connect Zstandard. ConnectSessionRawLitZstd reached 2,314 streams/s.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | ParentZstd | 6080 | 151 | 268 | 352 | 790 | 202 | 25833 | 125 | 831 |
| list | DeliveryZstd | 7481 | 117 | 208 | 278 | 596 | 166 | 26150 | 112 | 839 |
| list | BaseDeliveryZstd | 6978 | 127 | 225 | 289 | 610 | 180 | 25608 | 112 | 820 |
| list | Gate | 8758 | 100 | 180 | 245 | 488 | 144 | 28006 | 124 | 10729 |
| list | GatePacked | 6887 | 128 | 220 | 282 | 597 | 181 | 26299 | 125 | 8121 |
| list | GateZstd | 7150 | 122 | 223 | 300 | 575 | 175 | 26639 | 124 | 844 |
| list | Connect | 6893 | 132 | 240 | 379 | 597 | 214 | 42807 | 491 | 8053 |
| list | ConnectSession | 6869 | 136 | 239 | 379 | 665 | 216 | 42777 | 489 | 8052 |
| list | ConnectGzip | 4730 | 205 | 311 | 466 | 767 | 276 | 45166 | 493 | 947 |
| list | ConnectSessionGzip | 4734 | 206 | 303 | 460 | 753 | 275 | 45138 | 491 | 946 |
| list | ConnectZstd | 6033 | 160 | 253 | 394 | 807 | 219 | 48670 | 492 | 906 |
| list | ConnectSessionZstd | 5819 | 164 | 259 | 398 | 819 | 224 | 48340 | 490 | 905 |
| list | ConnectRawLitZstd | 6072 | 160 | 248 | 377 | 830 | 218 | 47257 | 492 | 906 |
| list | ConnectSessionRawLitZstd | 6075 | 156 | 253 | 411 | 808 | 216 | 47911 | 490 | 905 |
| stream32 | ParentZstd | 1468 | 650 | 1047 | 1304 | 1770 | 1645 | 267231 | 4929 | 10776 |
| stream32 | ParentTypedZstd | 1546 | 633 | 924 | 1238 | 1803 | 1522 | 162971 | 1873 | 10740 |
| stream32 | DeliveryTypedZstd | 2011 | 489 | 757 | 1035 | 1225 | 1170 | 132560 | 1550 | 9923 |
| stream32 | BaseDeliveryTypedZstd | 1908 | 493 | 804 | 988 | 1338 | 1235 | 132750 | 1550 | 9850 |
| stream32 | Gate | 1773 | 537 | 936 | 1176 | 1460 | 1334 | 268887 | 4918 | 80658 |
| stream32 | GatePacked | 1556 | 616 | 998 | 1317 | 1654 | 1578 | 269354 | 4925 | 57479 |
| stream32 | GateZstd | 1554 | 619 | 999 | 1290 | 1717 | 1557 | 267239 | 4927 | 10786 |
| stream32 | Connect | 2584 | 373 | 639 | 828 | 1046 | 817 | 148372 | 2880 | 47517 |
| stream32 | ConnectSession | 2509 | 385 | 648 | 860 | 1145 | 847 | 147679 | 2875 | 47516 |
| stream32 | ConnectGzip | 1467 | 658 | 958 | 1275 | 1697 | 1197 | 220022 | 2879 | 5668 |
| stream32 | ConnectSessionGzip | 1504 | 665 | 964 | 1312 | 1847 | 1169 | 218955 | 2871 | 5670 |
| stream32 | ConnectZstd | 1990 | 489 | 729 | 1057 | 1833 | 957 | 225214 | 2867 | 4475 |
| stream32 | ConnectSessionZstd | 2054 | 466 | 736 | 1026 | 1842 | 926 | 225787 | 2859 | 4475 |
| stream32 | ConnectRawLitZstd | 2293 | 414 | 679 | 934 | 2115 | 838 | 223079 | 2867 | 4673 |
| stream32 | ConnectSessionRawLitZstd | 2314 | 411 | 676 | 966 | 2022 | 841 | 223556 | 2858 | 4672 |
| stream32 | GateTyped | 2025 | 468 | 783 | 1139 | 1470 | 1172 | 164857 | 1857 | 80574 |
| stream32 | GateTypedPacked | 1740 | 558 | 872 | 1200 | 1499 | 1403 | 163995 | 1867 | 57416 |
| stream32 | GateTypedZstd | 1718 | 560 | 861 | 1141 | 1462 | 1393 | 163007 | 1866 | 10697 |

## [Fixed CPU placement](rpc-literals-fixed.jsonl)

All runs in this repeat used the same four physical performance cores. Stock GateZstd reached 8,238 calls/s on the list. The fastest compressed Connect control reached 7,719. For streams, stock typed Zstandard reached 1,859 against 1,832 and 1,835 for gzip. The ranges overlap. Both gzip controls used less CPU, had lower p99 and sent fewer bytes. The patched typed client reached 2,089 streams/s. The fastest Connect Zstandard control reached 2,791.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | ParentZstd | 7446 | 125 | 190 | 267 | 582 | 161 | 26868 | 124 | 816 |
| list | DeliveryZstd | 9042 | 102 | 162 | 231 | 558 | 134 | 27339 | 111 | 826 |
| list | BaseDeliveryZstd | 8196 | 113 | 172 | 238 | 596 | 146 | 26616 | 111 | 809 |
| list | Gate | 10340 | 90 | 137 | 190 | 423 | 118 | 29097 | 123 | 10719 |
| list | GatePacked | 8137 | 114 | 171 | 233 | 570 | 149 | 27292 | 124 | 8113 |
| list | GateZstd | 8238 | 113 | 174 | 254 | 599 | 147 | 27530 | 124 | 833 |
| list | Connect | 8657 | 103 | 187 | 304 | 575 | 162 | 42841 | 491 | 8053 |
| list | ConnectSession | 8546 | 103 | 195 | 332 | 570 | 161 | 42739 | 489 | 8052 |
| list | ConnectGzip | 6117 | 149 | 245 | 396 | 710 | 201 | 46046 | 493 | 946 |
| list | ConnectSessionGzip | 6053 | 150 | 247 | 382 | 697 | 203 | 44463 | 491 | 945 |
| list | ConnectZstd | 7409 | 122 | 206 | 327 | 698 | 167 | 47601 | 492 | 906 |
| list | ConnectSessionZstd | 7277 | 123 | 207 | 335 | 889 | 169 | 48297 | 490 | 905 |
| list | ConnectRawLitZstd | 7551 | 117 | 209 | 356 | 1001 | 164 | 49020 | 492 | 906 |
| list | ConnectSessionRawLitZstd | 7719 | 115 | 200 | 345 | 905 | 158 | 49686 | 490 | 905 |
| stream32 | ParentZstd | 1683 | 538 | 917 | 1212 | 1739 | 1295 | 268063 | 4923 | 10678 |
| stream32 | ParentTypedZstd | 1722 | 516 | 901 | 1271 | 2070 | 1192 | 163356 | 1865 | 10629 |
| stream32 | DeliveryTypedZstd | 2089 | 430 | 753 | 1008 | 1682 | 875 | 132292 | 1549 | 9911 |
| stream32 | BaseDeliveryTypedZstd | 1877 | 475 | 831 | 1138 | 1746 | 965 | 132460 | 1550 | 9879 |
| stream32 | Gate | 1973 | 440 | 860 | 1155 | 1948 | 1081 | 269502 | 4915 | 80585 |
| stream32 | GatePacked | 1716 | 526 | 943 | 1388 | 2160 | 1278 | 269018 | 4920 | 57392 |
| stream32 | GateZstd | 1675 | 536 | 948 | 1372 | 2895 | 1249 | 267323 | 4920 | 10669 |
| stream32 | Connect | 2939 | 295 | 569 | 768 | 1182 | 628 | 147273 | 2880 | 47439 |
| stream32 | ConnectSession | 2968 | 293 | 558 | 817 | 1540 | 628 | 146681 | 2875 | 47439 |
| stream32 | ConnectGzip | 1832 | 500 | 774 | 995 | 1472 | 897 | 214568 | 2879 | 5664 |
| stream32 | ConnectSessionGzip | 1835 | 501 | 786 | 1044 | 1782 | 902 | 214708 | 2871 | 5666 |
| stream32 | ConnectZstd | 2417 | 377 | 627 | 979 | 1887 | 694 | 222128 | 2867 | 4462 |
| stream32 | ConnectSessionZstd | 2437 | 372 | 626 | 917 | 1571 | 697 | 229811 | 2859 | 4462 |
| stream32 | ConnectRawLitZstd | 2791 | 320 | 557 | 923 | 1696 | 607 | 228999 | 2867 | 4656 |
| stream32 | ConnectSessionRawLitZstd | 2761 | 325 | 571 | 893 | 1660 | 605 | 220420 | 2858 | 4653 |
| stream32 | GateTyped | 2325 | 382 | 700 | 967 | 1618 | 914 | 165828 | 1850 | 80457 |
| stream32 | GateTypedPacked | 1918 | 473 | 803 | 1164 | 1873 | 1115 | 164675 | 1859 | 57336 |
| stream32 | GateTypedZstd | 1859 | 488 | 840 | 1111 | 1815 | 1113 | 163757 | 1863 | 10615 |

## Reproduce

Use the [Linux setup](load.md) at the revision with this report. Run from the repository root.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/batches.XXXXXX")
mkdir "$work/base" "$work/head"
git clone --local --no-checkout . "$work/source"
git -C "$work/source" checkout --detach 6d1a7973
(cd "$work/source" && sh benchmarks/capnp/testdata/delivery/build.sh "$work/base")
sh benchmarks/capnp/testdata/delivery/build.sh "$work/head"
compare_streams() {
  python3 benchmarks/capnp/load.py "$work/head/stock" --parent "$work/base/stock" --typed-parent --base-delivery "$work/base/delivery" --delivery "$work/head/delivery" "$@"
}
compare_streams --compression --cases stream32 list --rounds 5 > "$work/default.jsonl"
taskset -c 1,3,6,8 python3 benchmarks/capnp/load.py "$work/head/stock" --parent "$work/base/stock" --typed-parent --base-delivery "$work/base/delivery" --delivery "$work/head/delivery" --compression --cases stream32 list --rounds 5 > "$work/fixed.jsonl"
for file in "$work"/*.jsonl; do python3 benchmarks/capnp/load.py --summary "$file"; done
```

Choose four distinct performance cores from `lscpu -e=CPU,CORE,MAXMHZ` if the CPU numbering differs.
