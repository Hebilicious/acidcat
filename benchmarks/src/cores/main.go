package main

import (
	"context"
	"encoding/json"
	"os"
	"time"

	"github.com/Hebilicious/acidcat/examples/aircon/core-go/catalog"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	initStart := time.Now()
	list := catalog.Plot0List[int]().Run(func(context.Context, catalog.Plot0ListInput, *acidcat.Call[int, acidcat.NoFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, nil
	})
	app, err := catalog.Application[int]().Capability(list).ForwardRest(catalog.Declarations[int](), func(int) acidcat.Provider { panic("unexpected call") }).Build()
	check(err)
	initMs := time.Since(initStart).Seconds() * 1000
	start := time.Now()
	rendered := app.RenderCatalog()
	renderMs := time.Since(start).Seconds() * 1000
	check(os.WriteFile("rendered.json", []byte(rendered), 0600))
	start = time.Now()
	for range 100 {
		acidcat.OpenSession(app, "api", 0).Close()
	}
	sessionUs := time.Since(start).Seconds() * 1e4
	session := acidcat.OpenSession(app, "api", 0)
	var input any
	check(json.Unmarshal([]byte(os.Args[1]), &input))
	invoke := func() {
		result := session.Invoke(context.Background(), "plot0.list", input)
		if result.Kind != acidcat.OutcomeValue {
			panic(result)
		}
	}
	start = time.Now()
	invoke()
	firstCallMs := time.Since(start).Seconds() * 1000
	start = time.Now()
	for range 100 {
		invoke()
	}
	whereUs := time.Since(start).Seconds() * 1e4
	session.Close()
	served, err := remote.Serve("127.0.0.1:0", []remote.Route{
		{Prefix: "/mcp", Handler: mcp.NewSurface(app, 0, mcp.NewOptions("seed", "1"))},
		{Prefix: "/", Handler: httpapi.NewSurface(app, 0, httpapi.DefaultOptions())},
	})
	check(err)
	check(json.NewEncoder(os.Stdout).Encode(map[string]any{"url": served.URL(), "initMs": initMs, "firstCallMs": firstCallMs, "renderMs": renderMs, "sessionUs": sessionUs, "whereUs": whereUs}))
	os.Stdin.Read(make([]byte, 1))
	served.Close()
}
