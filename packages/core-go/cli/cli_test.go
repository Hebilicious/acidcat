package cli_test

import (
	"context"
	"strings"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
)

type greetInput struct {
	Name string `json:"name"`
	Loud bool   `json:"loud,omitempty"`
}

type greetOutput struct {
	Message string `json:"message"`
}

type mutedFailure struct {
	Reason string `json:"reason"`
}

func (mutedFailure) FailureTag() string { return "Muted" }

func TestCLIHumanFormatsAndAliasesBuilder(t *testing.T) {
	greet := acidcat.NewCapability[struct{}, greetInput, greetOutput, mutedFailure](
		"greet.say", "Greet someone.",
	).Audience("cli").Run(func(_ context.Context, in greetInput, call *acidcat.Call[struct{}, mutedFailure]) (greetOutput, error) {
		if in.Name == "nobody" {
			return greetOutput{}, call.Fail(mutedFailure{Reason: "silent"})
		}
		msg := "hello " + in.Name
		if in.Loud {
			msg = strings.ToUpper(msg)
		}
		return greetOutput{Message: msg}, nil
	})

	aliases := cli.NewCLIAliases().
		Alias("hi", greet).
		AliasWith("shout", greet, map[string]any{"loud": true}).
		AliasArguments("say-to", greet, "name")

	app, err := acidcat.NewApp[struct{}]().
		Title("Greeter").
		Description("Say hello.").
		Target("cli", "cli").
		CLIAliases("cli", aliases).
		Capability(greet).
		Build()
	if err != nil {
		t.Fatalf("build app: %v", err)
	}

	formats := cli.NewCLIFormats()
	cli.FormatCapability(formats, "greet.say", func(out greetOutput, ui *cli.CLIUI) string {
		if out.Message == "hello panic" {
			panic("boom")
		}
		return ui.Bold("GREETING: " + out.Message)
	})
	cli.FormatFailure(formats, "greet.say", func(f mutedFailure, ui *cli.CLIUI) string {
		return ui.Error("muted: " + f.Reason)
	})

	output := cli.NewCLIOutput().
		Values([]string{"--format", "-f"}, []cli.OutputValue{
			{Value: "text", Form: cli.OutputFormHuman},
			{Value: "json", Form: cli.OutputFormJSON},
		}).
		Switch([]string{"--json"}, cli.OutputFormJSON).
		DefaultForm(cli.OutputDefaultAuto).
		Formats(formats)

	run := func(args []string, autoForm cli.OutputForm, color bool) (int, string, string, string) {
		var stdout, stderr []string
		ioCfg := &cli.CLIIO{
			Stdout: func(s string) { stdout = append(stdout, s) },
			Stderr: func(s string) { stderr = append(stderr, s) },
			Write:  func(s string) { stdout = append(stdout, s) },
			Ctx:    context.Background(),
		}
		opts := cli.NewCLIOptions("greeter", "1.0.0").WithOutput(output)
		opts.AutoForm = &autoForm
		opts.Color = &color
		code, problem := cli.RunCLI(app, struct{}{}, opts, args, ioCfg)
		return code, strings.Join(stdout, "\n"), strings.Join(stderr, "\n"), problem
	}

	code, out, errOut, prob := run([]string{"say-to", "world"}, cli.OutputFormHuman, true)
	if prob != "" || code != cli.ExitValue || errOut != "" || out != "\x1b[1mGREETING: hello world\x1b[22m" {
		t.Fatalf("human format: code=%d prob=%q out=%q err=%q", code, prob, out, errOut)
	}

	code, out, _, prob = run([]string{"say-to", "panic"}, cli.OutputFormHuman, false)
	if prob != "" || code != cli.ExitValue || out != "message  hello panic" {
		t.Fatalf("panic fallback: code=%d prob=%q out=%q", code, prob, out)
	}

	code, out, _, prob = run([]string{"shout", "--name", "world", "--json"}, cli.OutputFormHuman, false)
	if prob != "" || code != cli.ExitValue || out != `{"message":"HELLO WORLD"}` {
		t.Fatalf("json switch: code=%d prob=%q out=%q", code, prob, out)
	}

	code, out, _, prob = run([]string{"hi", "--name", "nobody", "-f", "text"}, cli.OutputFormJSON, false)
	if prob != "" || code != cli.ExitFailure || out != "muted: silent" {
		t.Fatalf("failure format: code=%d prob=%q out=%q", code, prob, out)
	}

	_, probs := cli.NewCLIAliases().AliasDefault("--bad", greet).IntoCLIOptions()
	if len(probs) == 0 {
		t.Fatal("expected flag alias default problem")
	}
	_, probs = cli.NewCLIAliases().AliasDefault("a", greet).AliasDefault("b", greet).IntoCLIOptions()
	if len(probs) == 0 {
		t.Fatal("expected multiple default aliases problem")
	}

	badFormats := cli.NewCLIFormats()
	cli.FormatCapability(badFormats, "greet.say", func(out greetOutput, _ *cli.CLIUI) string { return out.Message })
	cli.FormatCapability(badFormats, "greet.say", func(out greetOutput, _ *cli.CLIUI) string { return out.Message })
	cli.FormatCapability(badFormats, "does.not.exist", func(out greetOutput, _ *cli.CLIUI) string { return out.Message })
	badOpts := cli.NewCLIOptions("greeter", "1.0.0").WithOutput(cli.NewCLIOutput().Formats(badFormats))
	_, prob = cli.RunCLI(app, struct{}{}, badOpts, []string{"--help"}, &cli.CLIIO{
		Stdout: func(string) {},
		Stderr: func(string) {},
		Write:  func(string) {},
		Ctx:    context.Background(),
	})
	if !strings.Contains(prob, "two formats") || !strings.Contains(prob, "does.not.exist") {
		t.Fatalf("expected format problems, got %q", prob)
	}

	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"hi", "--name", "--json"}, "GREETING: hello --json"},
		{[]string{"hi", "--format", "--help"}, "Usage: greeter hi"},
	} {
		code, out, errOut, prob = run(tc.args, cli.OutputFormHuman, false)
		if prob != "" || code != cli.ExitValue || errOut != "" || !strings.Contains(out, tc.want) {
			t.Fatalf("%v: code=%d prob=%q out=%q err=%q", tc.args, code, prob, out, errOut)
		}
	}
}

func TestCLIFlagCaseModesAndValidation(t *testing.T) {
	type copyInput struct {
		FromPath  string `json:"fromPath"`
		ToPath    string `json:"toPath"`
		SnakeName string `json:"snake_name,omitempty"`
	}
	copyCap := acidcat.NewCapability[struct{}, copyInput, copyInput, acidcat.NoFailure](
		"files.copy", "Copy a file.",
	).Audience("cli").Run(func(_ context.Context, in copyInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (copyInput, error) {
		return in, nil
	})
	exactApp, err := acidcat.NewApp[struct{}]().
		Target("cli", "cli").
		Capability(copyCap).
		Build()
	if err != nil {
		t.Fatalf("build exact app: %v", err)
	}
	var out []string
	code, prob := cli.RunCLI(exactApp, struct{}{}, cli.NewCLIOptions("files", "1.0.0"), []string{"files", "copy", "--fromPath", "a", "--toPath", "b", "--snake_name", "s"}, &cli.CLIIO{
		Stdout: func(s string) { out = append(out, s) },
		Stderr: func(string) {},
		Write:  func(string) {},
		Ctx:    context.Background(),
	})
	if prob != "" || code != cli.ExitValue || strings.Join(out, "\n") != `{"fromPath":"a","snake_name":"s","toPath":"b"}` {
		t.Fatalf("exact mode: code=%d prob=%q out=%q", code, prob, out)
	}

	kebabApp, err := acidcat.NewApp[struct{}]().
		TargetWith("cli", acidcat.Target{
			Surfaces: []string{"cli"},
			Options:  map[string]any{"cli": map[string]any{"flagCase": "kebab"}},
		}).
		Capability(copyCap).
		Build()
	if err != nil {
		t.Fatalf("build kebab app: %v", err)
	}
	out = nil
	code, prob = cli.RunCLI(kebabApp, struct{}{}, cli.NewCLIOptions("files", "1.0.0"), []string{"files", "copy", "--from-path", "a", "--to-path", "b", "--snake-name", "s"}, &cli.CLIIO{
		Stdout: func(s string) { out = append(out, s) },
		Stderr: func(string) {},
		Write:  func(string) {},
		Ctx:    context.Background(),
	})
	if prob != "" || code != cli.ExitValue || strings.Join(out, "\n") != `{"fromPath":"a","snake_name":"s","toPath":"b"}` {
		t.Fatalf("kebab mode: code=%d prob=%q out=%q", code, prob, out)
	}
	out = nil
	code, prob = cli.RunCLI(kebabApp, struct{}{}, cli.NewCLIOptions("files", "1.0.0"), []string{"files", "copy", "--fromPath", "a", "--to-path", "b"}, &cli.CLIIO{
		Stdout: func(s string) { out = append(out, s) },
		Stderr: func(string) {},
		Write:  func(string) {},
		Ctx:    context.Background(),
	})
	if prob != "" || code != cli.ExitInvalidInput || len(out) != 0 {
		t.Fatalf("kebab rejects camelCase: code=%d prob=%q out=%q", code, prob, out)
	}

	type badInput struct {
		MaxAge  int `json:"maxAge,omitempty"`
		MaxAge2 int `json:"max_age,omitempty"`
	}
	badCap := acidcat.NewCapability[struct{}, badInput, acidcat.NoOutput, acidcat.NoFailure](
		"bad.collide", "Collide.",
	).Audience("cli").Run(func(_ context.Context, _ badInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, nil
	})
	badApp, err := acidcat.NewApp[struct{}]().
		TargetWith("cli", acidcat.Target{
			Surfaces: []string{"cli"},
			Options:  map[string]any{"cli": map[string]any{"flagCase": "kebab"}},
		}).
		Capability(badCap).
		Build()
	if err != nil {
		t.Fatalf("build bad app: %v", err)
	}
	_, prob = cli.RunCLI(badApp, struct{}{}, cli.NewCLIOptions("bad", "1.0.0"), []string{"listCatalog"}, &cli.CLIIO{
		Stdout: func(string) {},
		Stderr: func(string) {},
		Write:  func(string) {},
		Ctx:    context.Background(),
	})
	if !strings.Contains(prob, "both give the CLI flag --max-age") {
		t.Fatalf("expected duplicate flag error, got %q", prob)
	}

	type reservedInput struct {
		Help    bool   `json:"Help,omitempty"`
		Version string `json:"Version,omitempty"`
	}
	reservedCap := acidcat.NewCapability[struct{}, reservedInput, acidcat.NoOutput, acidcat.NoFailure](
		"bad.reserved", "Reserved.",
	).Audience("cli").Run(func(_ context.Context, _ reservedInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, nil
	})
	for _, flagCase := range []string{"kebab", "any"} {
		reservedApp, err := acidcat.NewApp[struct{}]().
			TargetWith("cli", acidcat.Target{
				Surfaces: []string{"cli"},
				Options:  map[string]any{"cli": map[string]any{"flagCase": flagCase}},
			}).
			Capability(reservedCap).
			Build()
		if err != nil {
			t.Fatalf("build reserved app (%s): %v", flagCase, err)
		}
		_, prob = cli.RunCLI(reservedApp, struct{}{}, cli.NewCLIOptions("bad", "1.0.0"), []string{"listCatalog"}, &cli.CLIIO{
			Stdout: func(string) {},
			Stderr: func(string) {},
			Write:  func(string) {},
			Ctx:    context.Background(),
		})
		if !strings.Contains(prob, "gives the CLI flag --help, which is a reserved flag") ||
			!strings.Contains(prob, "gives the CLI flag --version, which is a reserved flag") {
			t.Fatalf("flagCase=%s: expected reserved flag errors, got %q", flagCase, prob)
		}
	}
}

func TestSharedFailureTagFormats(t *testing.T) {
	type offlineFailure struct {
		Tag   string `json:"_tag"`
		Since string `json:"since,omitempty"`
	}
	offlineSchema := map[string]any{
		"type":       "object",
		"required":   []any{"_tag"},
		"properties": map[string]any{"_tag": map[string]any{"const": "Offline"}, "since": map[string]any{"type": "string"}},
	}
	first := acidcat.NewCapability[struct{}, acidcat.NoInput, acidcat.NoOutput, offlineFailure](
		"probe.first", "First.",
	).Audience("cli").FailureSchemas(map[string]map[string]any{"Offline": offlineSchema}).Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, offlineFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, acidcat.Fail(offlineFailure{Tag: "Offline", Since: "10:00"})
	})
	second := acidcat.NewCapability[struct{}, acidcat.NoInput, acidcat.NoOutput, offlineFailure](
		"probe.second", "Second.",
	).Audience("cli").FailureSchemas(map[string]map[string]any{"Offline": offlineSchema}).Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, offlineFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, acidcat.Fail(offlineFailure{Tag: "Offline", Since: "11:00"})
	})
	app, err := acidcat.NewApp[struct{}]().Target("cli", "cli").Capability(first).Capability(second).Build()
	if err != nil {
		t.Fatalf("build app: %v", err)
	}

	formats := cli.NewCLIFormats()
	cli.FormatFailureTag(formats, "Offline", func(f offlineFailure, _ *cli.CLIUI) string {
		return "shared-offline " + f.Since
	})
	cli.FormatFailure(formats, "probe.second", func(f offlineFailure, _ *cli.CLIUI) string {
		return "override-offline " + f.Since
	})
	runWith := func(f *cli.CLIFormats, args ...string) (int, string, string) {
		var out []string
		opts := cli.NewCLIOptions("probe", "1.0.0").WithOutput(cli.NewCLIOutput().Switch([]string{"--human"}, cli.OutputFormHuman).Formats(f))
		code, prob := cli.RunCLI(app, struct{}{}, opts, append([]string{"--human"}, args...), &cli.CLIIO{
			Stdout: func(s string) { out = append(out, s) },
			Stderr: func(string) {},
			Write:  func(string) {},
			Ctx:    context.Background(),
		})
		return code, strings.Join(out, "\n"), prob
	}

	if code, out, prob := runWith(formats, "probe", "first"); prob != "" || code != cli.ExitFailure || out != "shared-offline 10:00" {
		t.Fatalf("shared failure: code=%d prob=%q out=%q", code, prob, out)
	}
	if code, out, prob := runWith(formats, "probe", "second"); prob != "" || code != cli.ExitFailure || out != "override-offline 11:00" {
		t.Fatalf("override failure: code=%d prob=%q out=%q", code, prob, out)
	}

	dup := cli.NewCLIFormats()
	cli.FormatFailureTag(dup, "Offline", func(offlineFailure, *cli.CLIUI) string { return "a" })
	cli.FormatFailureTag(dup, "Offline", func(offlineFailure, *cli.CLIUI) string { return "b" })
	if _, _, prob := runWith(dup, "probe", "first"); !strings.Contains(prob, "two formats for the failure of Offline") {
		t.Fatalf("expected duplicate failure tag error, got %q", prob)
	}

	unknown := cli.NewCLIFormats()
	cli.FormatFailureTag(unknown, "Unused", func(offlineFailure, *cli.CLIUI) string { return "x" })
	if _, _, prob := runWith(unknown, "probe", "first"); !strings.Contains(prob, "format for Unused, which is not a failure") {
		t.Fatalf("expected unknown failure tag error, got %q", prob)
	}
}

func TestCLIFlagSetStartupRejection(t *testing.T) {
	runCap := acidcat.NewCapability[struct{}, map[string]any, acidcat.NoOutput, acidcat.NoFailure](
		"probe.run", "Run.",
	).Audience("cli").InputSchema(map[string]any{
		"type": "object",
		"properties": map[string]any{
			"webhook":    map[string]any{"type": "object", "properties": map[string]any{"cert": map[string]any{"type": "string"}, "minTtlMs": map[string]any{"type": "integer"}}},
			"emptyChild": map[string]any{"type": "object", "properties": map[string]any{"": map[string]any{"type": "string"}}},
			"dashChild":  map[string]any{"type": "object", "properties": map[string]any{"-bad": map[string]any{"type": "string"}}},
			"spaceChild": map[string]any{"type": "object", "properties": map[string]any{"a b": map[string]any{"type": "string"}}},
		},
	}).Run(func(_ context.Context, _ map[string]any, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, nil
	})
	ticksEv := acidcat.NewEvent[struct{}, map[string]any, acidcat.NoPayload]("probe.ticks", "Ticks.").Audience("cli").
		InputSchema(map[string]any{"type": "object", "properties": map[string]any{"opts": map[string]any{"type": "object", "properties": map[string]any{"x": map[string]any{"type": "string"}}}}}).
		Subscribe(func(_ context.Context, _ map[string]any, _ *acidcat.Subscription[struct{}], _ func(acidcat.Emitted[acidcat.NoPayload]) error) error {
			return nil
		})
	start := func(flagCase string, flagSets map[string]any, out *cli.CLIOutput) string {
		cliOpts := map[string]any{"flagSets": flagSets}
		if flagCase != "" {
			cliOpts["flagCase"] = flagCase
		}
		app, err := acidcat.NewApp[struct{}]().
			TargetWith("cli", acidcat.Target{Surfaces: []string{"cli"}, Options: map[string]any{"cli": cliOpts}}).
			Capability(runCap).Event(ticksEv).Build()
		if err != nil {
			t.Fatalf("build app: %v", err)
		}
		opts := cli.NewCLIOptions("probe", "0.0.0")
		if out != nil {
			opts = opts.WithOutput(out)
		}
		_, prob := cli.RunCLI(app, struct{}{}, opts, []string{"listCatalog"}, &cli.CLIIO{Stdout: func(string) {}, Stderr: func(string) {}, Write: func(string) {}, Ctx: context.Background()})
		return prob
	}
	if prob := start("", map[string]any{"probe.missing": map[string]any{"webhook": map[string]any{}}}, nil); !strings.Contains(prob, "not a capability") {
		t.Fatalf("expected unknown capability error, got %q", prob)
	}
	if prob := start("", map[string]any{"probe.ticks": map[string]any{"opts": map[string]any{}}}, nil); !strings.Contains(prob, "not a capability") {
		t.Fatalf("expected event id rejection, got %q", prob)
	}
	for _, prop := range []string{"emptyChild", "dashChild", "spaceChild"} {
		if prob := start("exact", map[string]any{"probe.run": map[string]any{prop: map[string]any{}}}, nil); !strings.Contains(prob, "not a valid flag name") {
			t.Fatalf("expected invalid exact child segment for %s, got %q", prop, prob)
		}
	}
	if prob := start("any", map[string]any{"probe.run": map[string]any{"webhook": map[string]any{}}}, cli.NewCLIOutput().Switch([]string{"--webhookMinTtlMs"}, cli.OutputFormJSON)); !strings.Contains(prob, "--webhookMinTtlMs") {
		t.Fatalf("expected output flag collision error under any, got %q", prob)
	}
}

func TestCLIFlagSetsFlagCaseModes(t *testing.T) {
	runCap := acidcat.NewCapability[struct{}, map[string]any, map[string]any, acidcat.NoFailure](
		"probe.run", "Run.",
	).Audience("cli").InputSchema(map[string]any{
		"type": "object",
		"properties": map[string]any{
			"admin": map[string]any{
				"type":       "object",
				"properties": map[string]any{"powerLimit": map[string]any{"type": "integer"}},
			},
		},
	}).OutputSchema(map[string]any{"type": "object"}).Run(func(_ context.Context, in map[string]any, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
		return in, nil
	})
	execMode := func(flagCase string, args ...string) (int, string, string) {
		cliOpts := map[string]any{"flagSets": map[string]any{"probe.run": map[string]any{"admin": map[string]any{}}}}
		if flagCase != "" {
			cliOpts["flagCase"] = flagCase
		}
		app, err := acidcat.NewApp[struct{}]().
			TargetWith("cli", acidcat.Target{Surfaces: []string{"cli"}, Options: map[string]any{"cli": cliOpts}}).
			Capability(runCap).Build()
		if err != nil {
			t.Fatalf("build app (%s): %v", flagCase, err)
		}
		var out, errOut []string
		code, prob := cli.RunCLI(app, struct{}{}, cli.NewCLIOptions("probe", "0.0.0"), args, &cli.CLIIO{
			Stdout: func(s string) { out = append(out, s) },
			Stderr: func(s string) { errOut = append(errOut, s) },
			Write:  func(s string) { out = append(out, s) },
			Ctx:    context.Background(),
		})
		if prob != "" {
			t.Fatalf("unexpected startup problem (%s): %q", flagCase, prob)
		}
		return code, strings.Join(out, "\n"), strings.Join(errOut, "\n")
	}

	wantJSON := `{"admin":{"powerLimit":5}}`
	if code, out, errOut := execMode("", "probe", "run", "--admin-powerLimit", "5"); code != cli.ExitValue || errOut != "" || out != wantJSON {
		t.Fatalf("exact mode: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := execMode("kebab", "probe", "run", "--admin-power-limit", "5"); code != cli.ExitValue || errOut != "" || out != wantJSON {
		t.Fatalf("kebab mode: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := execMode("kebab", "probe", "run", "--admin-powerLimit", "5"); code != cli.ExitInvalidInput || out != "" || errOut == "" {
		t.Fatalf("kebab rejects exact spelling: code=%d out=%q err=%q", code, out, errOut)
	}
}
