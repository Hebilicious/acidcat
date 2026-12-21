#!/usr/bin/env nu

cd $env.FILE_PWD
node ../../packages/cli/src/main.ts generate capnp acidcatgen/parcel.acidcat.json --out acidcatgen/parcel.capnp --bindings acidcatgen/parcel.bindings.json

mkdir ../../.tmp capnpgen
let work = mktemp --directory --tmpdir-path ("../../.tmp" | path expand) parcel.XXXXXX
try {
    let plugin = $work | path join capnpc-go
    let schema = $work | path join parcel.capnp
    go build -o $plugin capnproto.org/go/capnp/v3/capnpc-go
    let std = go list -m -f '{{.Dir}}/std' capnproto.org/go/capnp/v3

    cp acidcatgen/parcel.capnp $schema
    'using Go = import "/go.capnp";
$Go.package("capnpgen");
$Go.import("github.com/Hebilicious/acidcat/benchmarks/capnp/capnpgen");
' | save --append --raw $schema
    capnp compile -I $std $"--src-prefix=($work)" -o $"($plugin):capnpgen" $schema
} finally {
    rm --recursive $work
}

go run ./tools/genpb
