#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p ../../.tmp capnpgen
work=$(mktemp -d ../../.tmp/parcel.XXXXXX)
trap 'rm -rf "$work"' EXIT
node ../../packages/cli/src/main.ts generate parcel.acidcat.json --capnp --out parcel.capnp
go build -o "$work/capnpc-go" capnproto.org/go/capnp/v3/capnpc-go
std=$(go list -m -f '{{.Dir}}/std' capnproto.org/go/capnp/v3)
cat parcel.capnp > "$work/parcel.capnp"
cat >> "$work/parcel.capnp" <<'GO'
using Go = import "/go.capnp";
$Go.package("capnpgen");
$Go.import("github.com/Hebilicious/acidcat/benchmarks/capnp/capnpgen");
GO
capnp compile -I"$std" --src-prefix="$work" -o"$PWD/$work/capnpc-go":capnpgen "$work/parcel.capnp"
go run ./tools/genpb
