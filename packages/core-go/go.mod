module github.com/Hebilicious/acidcat/packages/core-go

go 1.26.0

require (
	github.com/Hebilicious/acidcat/packages/catalog/go v0.7.0
	github.com/coder/websocket v1.8.16
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3
	go.yaml.in/yaml/v4 v4.0.0
	golang.org/x/net v0.63.0
)

require golang.org/x/text v0.44.0 // indirect

replace github.com/Hebilicious/acidcat/packages/catalog/go => ../catalog/go
