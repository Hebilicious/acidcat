package formatter

import "strings"

func Format(source string, path *string, check bool) (changed []string, text *string, refused bool) {
	name := "-"
	if path != nil {
		name = *path
	}
	if name == "refuse" {
		return nil, nil, true
	}
	formatted := strings.ReplaceAll(source, "\t", "  ")
	changed = []string{}
	if formatted != source {
		changed = append(changed, name)
	}
	if path == nil && !check {
		text = &formatted
	}
	return changed, text, false
}
