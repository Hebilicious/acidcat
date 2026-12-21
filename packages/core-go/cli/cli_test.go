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
