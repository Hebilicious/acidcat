package template

import "strings"

func Filled(tmpl string, pairs ...string) string {
	parts := make(map[string]string, len(pairs)/2)
	for i := 0; i+1 < len(pairs); i += 2 {
		parts[pairs[i]] = pairs[i+1]
	}
	return Fill(tmpl, parts)
}

func Fill(tmpl string, parts map[string]string) string {
	var b strings.Builder
	b.Grow(len(tmpl))
	rest := tmpl
	for {
		open := strings.IndexByte(rest, '{')
		if open < 0 {
			b.WriteString(rest)
			return b.String()
		}
		b.WriteString(rest[:open])
		fromBrace := rest[open:]
		closeIdx := strings.IndexByte(fromBrace, '}')
		if closeIdx > 0 {
			if val, ok := parts[fromBrace[1:closeIdx]]; ok {
				b.WriteString(val)
				rest = fromBrace[closeIdx+1:]
				continue
			}
		}
		b.WriteByte('{')
		rest = fromBrace[1:]
	}
}
