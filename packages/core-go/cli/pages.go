package cli

import (
	"math"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type PagesKind string

const (
	PagesNoLimit   PagesKind = "none"
	PagesAnyLimit  PagesKind = "any"
	PagesLimitUpTo PagesKind = "up-to"
)

type Pages struct {
	Kind    PagesKind
	Maximum int64
}

type PageStep struct {
	Done      bool
	Last      any
	NextInput any
	Gathered  []any
}

func PagesOf(input, output map[string]any, defs map[string]map[string]any) *Pages {
	if input == nil || output == nil {
		return nil
	}
	propertiesOf := func(schema map[string]any) map[string]any {
		resolved := acidcat.Resolve(schema, defs)
		if props, ok := resolved["properties"].(map[string]any); ok {
			return props
		}
		return map[string]any{}
	}
	properties := propertiesOf(input)
	page := propertiesOf(output)
	typeOf := func(schemas map[string]any, name string) (any, bool) {
		prop, ok := schemas[name].(map[string]any)
		if !ok {
			return nil, false
		}
		t, exists := acidcat.Resolve(prop, defs)["type"]
		return t, exists
	}
	cursorType, hasCursor := typeOf(properties, "cursor")
	itemsType, hasItems := typeOf(page, "items")
	_, hasNextCursor := page["nextCursor"]
	if !hasCursor || cursorType != "string" || !hasItems || itemsType != "array" || !hasNextCursor {
		return nil
	}
	limitProp, ok := properties["limit"].(map[string]any)
	if !ok {
		return &Pages{Kind: PagesNoLimit}
	}
	limitSchema := acidcat.Resolve(limitProp, defs)
	if limitSchema["type"] != "integer" {
		return &Pages{Kind: PagesNoLimit}
	}
	if maxVal, ok := positiveInt(limitSchema["maximum"]); ok {
		return &Pages{Kind: PagesLimitUpTo, Maximum: maxVal}
	}
	return &Pages{Kind: PagesAnyLimit}
}

func positiveInt(v any) (int64, bool) {
	switch n := v.(type) {
	case int:
		if n >= 1 {
			return int64(n), true
		}
	case int64:
		if n >= 1 {
			return n, true
		}
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) && math.Trunc(n) == n && n >= 1 {
			return int64(n), true
		}
	}
	return 0, false
}

func asFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) {
			return n, true
		}
	}
	return 0, false
}

func asInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) && math.Trunc(n) == n && math.Abs(n) < 9007199254740992 {
			return int64(n), true
		}
	}
	return 0, false
}

func pageInput(p Pages, input any, gathered int) any {
	obj, ok := input.(map[string]any)
	if !ok {
		return acidcat.DeepCopy(input)
	}
	var limitVal any
	hasLimitVal := false
	rawWanted, hasWanted := obj["limit"]
	switch {
	case p.Kind == PagesNoLimit:
	case p.Kind == PagesLimitUpTo && !hasWanted:
		limitVal = p.Maximum
		hasLimitVal = true
	case hasWanted:
		if wantedInt, ok := asInt64(rawWanted); ok {
			remaining := wantedInt - int64(gathered)
			if p.Kind == PagesLimitUpTo && remaining > p.Maximum {
				remaining = p.Maximum
			}
			limitVal = remaining
			hasLimitVal = true
		} else if wantedFloat, ok := asFloat64(rawWanted); ok {
			remaining := wantedFloat - float64(gathered)
			if p.Kind == PagesLimitUpTo && remaining > float64(p.Maximum) {
				remaining = float64(p.Maximum)
			}
			limitVal = remaining
			hasLimitVal = true
		}
	}
	sent := acidcat.DeepCopyMap(obj)
	if hasLimitVal {
		sent["limit"] = limitVal
	}
	return sent
}

func FirstPage(p Pages, input any) any {
	return pageInput(p, input, 0)
}

func AfterPage(p Pages, input any, items []any, page any) PageStep {
	pageObj, ok := page.(map[string]any)
	if !ok {
		return PageStep{Done: true, Last: page}
	}
	gathered := make([]any, len(items))
	copy(gathered, items)
	if pageItems, ok := pageObj["items"].([]any); ok {
		gathered = append(gathered, pageItems...)
	}
	reached := false
	if p.Kind != PagesNoLimit {
		if inObj, ok := input.(map[string]any); ok {
			if wanted, ok := asFloat64(inObj["limit"]); ok && float64(len(gathered)) >= wanted {
				reached = true
			}
		}
	}
	if nextCursor, ok := pageObj["nextCursor"].(string); ok && !reached {
		next, ok := pageInput(p, input, len(gathered)).(map[string]any)
		if !ok {
			next = map[string]any{}
		}
		next["cursor"] = nextCursor
		return PageStep{
			Done:      false,
			NextInput: next,
			Gathered:  gathered,
		}
	}
	out := acidcat.DeepCopyMap(pageObj)
	out["items"] = gathered
	return PageStep{Done: true, Last: out}
}

func requiredContains(schema map[string]any, name string) bool {
	req, ok := schema["required"].([]any)
	if !ok {
		return false
	}
	for _, item := range req {
		if s, ok := item.(string); ok && s == name {
			return true
		}
	}
	return false
}
