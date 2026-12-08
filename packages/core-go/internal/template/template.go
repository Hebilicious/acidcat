package template

import "strings"

func Filled(tmpl string, pairs ...string) string {
	result := tmpl
	for i := 0; i+1 < len(pairs); i += 2 {
		result = strings.ReplaceAll(result, "{"+pairs[i]+"}", pairs[i+1])
	}
	return result
}
