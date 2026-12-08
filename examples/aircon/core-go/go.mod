module github.com/Hebilicious/acidcat/examples/aircon/core-go

go 1.26.0

require github.com/Hebilicious/acidcat/packages/core-go v0.0.0

require (
	github.com/Hebilicious/acidcat/packages/catalog/go v0.6.0 // indirect
	github.com/coder/websocket v1.8.16 // indirect
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3 // indirect
	go.yaml.in/yaml/v4 v4.0.0 // indirect
	golang.org/x/net v0.63.0 // indirect
	golang.org/x/text v0.44.0 // indirect
)

replace (
	github.com/Hebilicious/acidcat/packages/catalog/go => ../../../packages/catalog/go
	github.com/Hebilicious/acidcat/packages/core-go => ../../../packages/core-go
)
