module github.com/Hebilicious/acidcat/benchmarks/capnp

go 1.26.2

require (
	capnproto.org/go/capnp/v3 v3.1.0-alpha.2
	connectrpc.com/connect v1.21.1
	github.com/Hebilicious/acidcat/packages/core-go v0.0.0-00010101000000-000000000000
	github.com/klauspost/compress v1.20.5
	golang.org/x/net v0.65.0
	google.golang.org/protobuf v1.36.12
)

require (
	github.com/Hebilicious/acidcat/packages/catalog/go v0.7.0 // indirect
	github.com/coder/websocket v1.8.16 // indirect
	github.com/colega/zeropool v0.0.0-20230505084239-6fb4a4f75381 // indirect
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3 // indirect
	go.yaml.in/yaml/v4 v4.0.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/text v0.45.0 // indirect
)

replace github.com/Hebilicious/acidcat/packages/core-go => ../../packages/core-go

replace github.com/Hebilicious/acidcat/packages/catalog/go => ../../packages/catalog/go
