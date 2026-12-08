module github.com/Hebilicious/acidcat/packages/core-go

go 1.27

require (
	github.com/Hebilicious/acidcat/packages/catalog/go v0.6.0
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3
	go.yaml.in/yaml/v4 v4.0.0
)

require golang.org/x/text v0.14.0 // indirect

replace github.com/Hebilicious/acidcat/packages/catalog/go => ../catalog/go
