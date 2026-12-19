package cli

import (
	"fmt"
	"slices"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type viewChoice struct {
	name string
	json bool
}

func beforeStop(args []string) []string {
	if stop := slices.Index(args, "--"); stop >= 0 {
		return args[:stop]
	}
	return args
}

func (p *printer) viewArgs(entry map[string]any, args []string, valueFlags []string) ([]string, *acidcat.CallFailure) {
	views, ok := entry["views"].(map[string]any)
	if !ok {
		return args, nil
	}
	flags := beforeStop(args)
	rest := make([]string, 0, len(args))
	for i := 0; i < len(flags); i++ {
		switch flags[i] {
		case "--json":
			p.choice.json = true
		case "--view":
			if p.choice.name != "" || i+1 == len(flags) {
				return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "Give one view name after --view.")
			}
			i++
			p.choice.name = flags[i]
			if _, exists := views[p.choice.name]; !exists {
				return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("Unknown view %s.", p.choice.name))
			}
		default:
			arg := flags[i]
			rest = append(rest, arg)
			if !strings.Contains(arg, "=") && slices.Contains(valueFlags, arg) && i+1 < len(flags) {
				i++
				rest = append(rest, flags[i])
			}
		}
	}
	if p.choice.name != "" && p.choice.json {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "Use either --json or --view.")
	}
	if p.choice.json {
		p.form = OutputFormJSON
	}
	return append(rest, args[len(flags):]...), nil
}

func (choice viewChoice) project(views map[string]any, order []any, report any) (any, string, *acidcat.CallFailure) {
	if choice.json {
		return report, "application/json", nil
	}
	if choice.name != "" {
		order = []any{choice.name}
	}
	for _, key := range order {
		name, _ := key.(string)
		view := objectAt(views, name)
		selector, _ := view["select"].(string)
		media, _ := view["contentMediaType"].(string)
		if value, found := (acidcat.OutputView{Select: selector}).Project(report); found {
			return value, media, nil
		}
	}
	if choice.name != "" {
		return nil, "", acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("View %s is unavailable.", choice.name))
	}
	return report, "application/json", nil
}
