package mcp

import (
	"encoding/base64"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const (
	base64Prefix   = "=?base64?"
	base64Suffix   = "?="
	maxSafeInteger = 9007199254740991.0
)

type headerState int

const (
	headerAbsent headerState = iota
	headerText
	headerNotText
)

type readHeader struct {
	state headerState
	text  string
}

func getHeader(headers http.Header, name string) readHeader {
	values := headers.Values(name)
	if len(values) == 0 {
		return readHeader{state: headerAbsent}
	}
	return readHeader{state: headerText, text: values[0]}
}

func (h readHeader) decoded() (string, bool) {
	if h.state != headerText {
		return "", false
	}
	return decodeHeaderValue(h.text)
}

func decodeHeaderValue(value string) (string, bool) {
	sentinel := len(value) >= len(base64Prefix)+len(base64Suffix) &&
		strings.HasPrefix(value, base64Prefix) &&
		strings.HasSuffix(value, base64Suffix)
	if !sentinel {
		for _, r := range value {
			if !(r == '\t' || (r >= ' ' && r <= '~')) {
				return "", false
			}
		}
		return value, true
	}
	encoded := value[len(base64Prefix) : len(value)-len(base64Suffix)]
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", false
	}
	if !utf8.Valid(raw) {
		return "", false
	}
	return string(raw), true
}

type headerProp struct {
	header string
	path   []string
}

func headerProperties(schema map[string]any) []headerProp {
	type item struct {
		schema map[string]any
		path   []string
	}
	var found []headerProp
	pending := []item{{schema: schema}}
	for len(pending) > 0 {
		cur := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		props, ok := cur.schema["properties"].(map[string]any)
		if !ok {
			continue
		}
		keys := make([]string, 0, len(props))
		for k := range props {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		for i := len(keys) - 1; i >= 0; i-- {
			name := keys[i]
			prop, ok := props[name].(map[string]any)
			if !ok {
				continue
			}
			nextPath := append(append([]string{}, cur.path...), name)
			if hName, ok := prop["x-mcp-header"].(string); ok {
				found = append(found, headerProp{header: hName, path: nextPath})
			}
			pending = append(pending, item{schema: prop, path: nextPath})
		}
	}
	return found
}

func argumentAt(arguments any, path []string) (any, bool) {
	cur := arguments
	for _, key := range path {
		obj, ok := cur.(map[string]any)
		if !ok {
			return nil, false
		}
		val, exists := obj[key]
		if !exists {
			return nil, false
		}
		cur = val
	}
	return cur, true
}

func headerAgrees(h readHeader, value any, present bool) bool {
	if !present || value == nil {
		return h.state == headerAbsent
	}
	decoded, ok := h.decoded()
	if !ok {
		return false
	}
	switch v := value.(type) {
	case string:
		return v == decoded
	case bool:
		return decoded == strconv.FormatBool(v)
	case float64:
		if math.Trunc(v) != v || math.Abs(v) > maxSafeInteger {
			return false
		}
		trimmed := strings.TrimSpace(decoded)
		if trimmed == "" {
			return false
		}
		parsed, err := strconv.ParseFloat(trimmed, 64)
		return err == nil && parsed == v
	default:
		return false
	}
}

func headerMismatch(headers http.Header, method string, params map[string]any, inputSchema map[string]any) string {
	m := getHeader(headers, "Mcp-Method")
	if m.state != headerText || m.text != method {
		return "The Mcp-Method header does not agree with the method of the request."
	}
	var member string
	if slices.Contains(facts.MCPNamedMethods, method) {
		member = "name"
	} else if slices.Contains(facts.MCPURINamedMethods, method) {
		member = "uri"
	}
	if member != "" {
		name, okName := params[member].(string)
		decoded, okDec := getHeader(headers, "Mcp-Name").decoded()
		if !okName || !okDec || decoded != name {
			return fmt.Sprintf("The Mcp-Name header does not agree with params.%s.", member)
		}
	}
	if inputSchema != nil {
		args, hasArgs := params["arguments"]
		for _, prop := range headerProperties(inputSchema) {
			var val any
			var present bool
			if hasArgs {
				val, present = argumentAt(args, prop.path)
			}
			if !headerAgrees(getHeader(headers, "Mcp-Param-"+prop.header), val, present) {
				return fmt.Sprintf("The Mcp-Param-%s header does not agree with params.arguments.%s.", prop.header, strings.Join(prop.path, "."))
			}
		}
	}
	return ""
}
