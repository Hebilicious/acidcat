package cli

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

type OutputForm string

const (
	OutputFormJSON  OutputForm = "json"
	OutputFormHuman OutputForm = "human"
)

func isTruthyEnv(value string, exists bool) bool {
	if !exists {
		return false
	}
	trimmed := strings.TrimFunc(value, func(r rune) bool {
		return slices.Contains(facts.TrimCharacters, r)
	})
	lower := asciiLower(trimmed)
	return !slices.Contains(facts.FalseValues, lower)
}

func asciiLower(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + ('a' - 'A')
		}
	}
	return string(b)
}

func OutputFormFromEnv(isTerminal bool, env func(string) (string, bool)) OutputForm {
	if env == nil {
		env = func(string) (string, bool) { return "", false }
	}
	automated := isTruthyEnv(env(facts.CIVariable))
	if !automated {
		for _, name := range facts.AgentVariables {
			if isTruthyEnv(env(name)) {
				automated = true
				break
			}
		}
	}
	if isTerminal && !automated {
		return OutputFormHuman
	}
	return OutputFormJSON
}

func OutputColorFromEnv(isTerminal bool, env func(string) (string, bool)) bool {
	if !isTerminal {
		return false
	}
	if env == nil {
		return true
	}
	val, exists := env("NO_COLOR")
	return !exists || val == ""
}

type CLIUI struct {
	color bool
}

func NewCLIUI(color bool) *CLIUI {
	return &CLIUI{color: color}
}

func (u *CLIUI) style(text, open, close string) string {
	if u != nil && u.color {
		return "\x1b[" + open + "m" + text + "\x1b[" + close + "m"
	}
	return text
}

func (u *CLIUI) Bold(text string) string {
	return u.style(text, "1", "22")
}

func (u *CLIUI) Dim(text string) string {
	return u.style(text, "2", "22")
}

func (u *CLIUI) Ok(text string) string {
	return u.style(text, "32", "39")
}

func (u *CLIUI) Warn(text string) string {
	return u.style(text, "33", "39")
}

func (u *CLIUI) Error(text string) string {
	return u.style(text, "31", "39")
}

func (u *CLIUI) Table(header []string, rows [][]string) string {
	return strings.Join(formatTable(header, rows), "\n")
}

type formattedKind int

const (
	formattedValue formattedKind = iota
	formattedFailure
	formattedFailureTag
	formattedPayload
)

type formatEntry struct {
	kind   formattedKind
	id     string
	format func(value any, ui *CLIUI) (string, bool)
}

type CLIFormats struct {
	entries  []formatEntry
	problems []string
}

func NewCLIFormats() *CLIFormats {
	return &CLIFormats{}
}

func (f *CLIFormats) add(kind formattedKind, id string, fn func(value any, ui *CLIUI) (string, bool)) *CLIFormats {
	for _, existing := range f.entries {
		if existing.kind == kind && existing.id == id {
			what := "the value"
			switch kind {
			case formattedFailure:
				what = "the failures"
			case formattedFailureTag:
				what = "the failure"
			case formattedPayload:
				what = "the payload"
			}
			f.problems = append(f.problems, fmt.Sprintf("The command line has two formats for %s of %s.", what, id))
			break
		}
	}
	f.entries = append(f.entries, formatEntry{
		kind:   kind,
		id:     id,
		format: fn,
	})
	return f
}

func FormatCapability[O any](f *CLIFormats, id string, fn func(O, *CLIUI) string) *CLIFormats {
	return f.add(formattedValue, id, func(value any, ui *CLIUI) (string, bool) {
		var decoded O
		if err := acidcat.Decode(value, &decoded); err != nil {
			return "", false
		}
		return fn(decoded, ui), true
	})
}

func FormatFailure[F any](f *CLIFormats, id string, fn func(F, *CLIUI) string) *CLIFormats {
	return f.add(formattedFailure, id, func(value any, ui *CLIUI) (string, bool) {
		var decoded F
		if err := acidcat.Decode(value, &decoded); err != nil {
			return "", false
		}
		return fn(decoded, ui), true
	})
}

func FormatFailureTag[F any](f *CLIFormats, tag string, fn func(F, *CLIUI) string) *CLIFormats {
	return f.add(formattedFailureTag, tag, func(value any, ui *CLIUI) (string, bool) {
		var decoded F
		if err := acidcat.Decode(value, &decoded); err != nil {
			return "", false
		}
		return fn(decoded, ui), true
	})
}

func FormatEvent[P any](f *CLIFormats, id string, fn func(P, *CLIUI) string) *CLIFormats {
	return f.add(formattedPayload, id, func(value any, ui *CLIUI) (string, bool) {
		var decoded P
		if err := acidcat.Decode(value, &decoded); err != nil {
			return "", false
		}
		return fn(decoded, ui), true
	})
}

func (f *CLIFormats) CapabilityRaw(id string, fn func(any, *CLIUI) string) *CLIFormats {
	return f.add(formattedValue, id, func(value any, ui *CLIUI) (string, bool) {
		return fn(value, ui), true
	})
}

func (f *CLIFormats) FailureRaw(id string, fn func(map[string]any, *CLIUI) string) *CLIFormats {
	return f.add(formattedFailure, id, func(value any, ui *CLIUI) (string, bool) {
		obj, ok := value.(map[string]any)
		if !ok {
			return "", false
		}
		return fn(obj, ui), true
	})
}

func (f *CLIFormats) EventRaw(id string, fn func(any, *CLIUI) string) *CLIFormats {
	return f.add(formattedPayload, id, func(value any, ui *CLIUI) (string, bool) {
		return fn(value, ui), true
	})
}

func (f *CLIFormats) Problems(target string, capabilityIDs, eventIDs []string, failureTags ...string) []string {
	problems := append([]string(nil), f.problems...)
	for _, entry := range f.entries {
		var ids []string
		var what string
		switch entry.kind {
		case formattedPayload:
			ids = eventIDs
			what = "an event"
		case formattedFailureTag:
			ids = failureTags
			what = "a failure"
		default:
			ids = capabilityIDs
			what = "a capability"
		}
		if !slices.Contains(ids, entry.id) {
			problems = append(problems, fmt.Sprintf(
				"The command line has a format for %s, which is not %s in the catalog of the target %s.",
				entry.id, what, target,
			))
		}
	}
	return problems
}

func (f *CLIFormats) render(kind formattedKind, id string, value any, ui *CLIUI) string {
	for _, entry := range f.entries {
		if entry.kind == kind && entry.id == id {
			if out, ok := safeRender(entry.format, value, ui); ok {
				return out
			}
			return Layout(value)
		}
	}
	if kind == formattedFailure {
		if obj, ok := value.(map[string]any); ok {
			if tag, ok := obj["_tag"].(string); ok {
				for _, entry := range f.entries {
					if entry.kind == formattedFailureTag && entry.id == tag {
						if out, ok := safeRender(entry.format, value, ui); ok {
							return out
						}
						break
					}
				}
			}
		}
	}
	return Layout(value)
}

func safeRender(fn func(any, *CLIUI) (string, bool), value any, ui *CLIUI) (out string, ok bool) {
	defer func() {
		if recover() != nil {
			out = ""
			ok = false
		}
	}()
	return fn(value, ui)
}

func Layout(value any) string {
	if value == nil {
		return ""
	}
	return strings.Join(layoutLines(value), "\n")
}

func isScalar(v any) bool {
	switch v.(type) {
	case []any, map[string]any:
		return false
	default:
		return true
	}
}

func isOneLine(v any) bool {
	switch val := v.(type) {
	case []any:
		for _, item := range val {
			if !isScalar(item) {
				return false
			}
		}
		return true
	case map[string]any:
		return false
	default:
		return true
	}
}

func formatScalar(v any) string {
	switch val := v.(type) {
	case nil:
		return "null"
	case string:
		return val
	case bool:
		if val {
			return "true"
		}
		return "false"
	case int:
		return strconv.Itoa(val)
	case int64:
		return strconv.FormatInt(val, 10)
	case uint64:
		return strconv.FormatUint(val, 10)
	case float64:
		return formatNumber(val)
	default:
		data, err := json.Marshal(val)
		if err != nil {
			return fmt.Sprint(val)
		}
		return string(data)
	}
}

func formatNumber(n float64) string {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return "null"
	}
	if n == 0 {
		return "0"
	}
	size := math.Abs(n)
	if size < 1e-6 || size >= 1e21 {
		text := strconv.FormatFloat(n, 'e', -1, 64)
		// Strip leading zeros in exponent (Go writes e+07 / e-07, JS writes e+7 / e-7).
		if mantissa, exp, ok := strings.Cut(text, "e"); ok && len(exp) >= 2 {
			sign := exp[:1]
			digits := strings.TrimLeft(exp[1:], "0")
			if digits == "" {
				digits = "0"
			}
			return mantissa + "e" + sign + digits
		}
		return text
	}
	if math.Trunc(n) == n && size < 9007199254740992 {
		return strconv.FormatInt(int64(n), 10)
	}
	return strconv.FormatFloat(n, 'f', -1, 64)
}

func layoutLines(v any) []string {
	switch val := v.(type) {
	case []any:
		return arrayLines(val)
	case map[string]any:
		return objectLines(val)
	default:
		return []string{formatScalar(val)}
	}
}

func arrayLines(items []any) []string {
	if len(items) == 0 {
		return []string{"(none)"}
	}
	allScalar := true
	for _, item := range items {
		if !isScalar(item) {
			allScalar = false
			break
		}
	}
	if allScalar {
		parts := make([]string, len(items))
		for i, item := range items {
			parts[i] = formatScalar(item)
		}
		return []string{strings.Join(parts, ", ")}
	}
	allRowObjects := true
	rows := make([]map[string]any, 0, len(items))
	for _, item := range items {
		obj, ok := item.(map[string]any)
		if !ok {
			allRowObjects = false
			break
		}
		for _, val := range obj {
			if !isOneLine(val) {
				allRowObjects = false
				break
			}
		}
		if !allRowObjects {
			break
		}
		rows = append(rows, obj)
	}
	if allRowObjects {
		var columns []string
		for _, row := range rows {
			for _, k := range sortedKeys(row) {
				if !slices.Contains(columns, k) {
					columns = append(columns, k)
				}
			}
		}
		cells := make([][]string, len(rows))
		for i, row := range rows {
			line := make([]string, len(columns))
			for j, col := range columns {
				if cellVal, exists := row[col]; exists {
					line[j] = strings.Join(layoutLines(cellVal), "\n")
				}
			}
			cells[i] = line
		}
		return formatTable(columns, cells)
	}
	var out []string
	for _, item := range items {
		for idx, line := range layoutLines(item) {
			prefix := "  "
			if idx == 0 {
				prefix = "- "
			}
			out = append(out, strings.TrimRight(prefix+line, " \t"))
		}
	}
	return out
}

func objectLines(members map[string]any) []string {
	if len(members) == 0 {
		return []string{"(empty)"}
	}
	keys := sortedKeys(members)
	keyWidth := 0
	for _, k := range keys {
		if isOneLine(members[k]) {
			w := utf16Len(k)
			if w > keyWidth {
				keyWidth = w
			}
		}
	}
	var result []string
	for _, k := range keys {
		val := members[k]
		if isOneLine(val) {
			pad := strings.Repeat(" ", keyWidth-utf16Len(k))
			result = append(result, strings.TrimRight(k+pad+"  "+strings.Join(layoutLines(val), " "), " \t"))
		} else {
			result = append(result, k+":")
			for _, line := range layoutLines(val) {
				result = append(result, strings.TrimRight("  "+line, " \t"))
			}
		}
	}
	return result
}

func formatTable(header []string, rows [][]string) []string {
	all := make([][]string, 0, len(rows)+1)
	all = append(all, header)
	for _, row := range rows {
		n := len(row)
		if n > len(header) {
			n = len(header)
		}
		all = append(all, row[:n])
	}
	return aligned(all)
}

func aligned(all [][]string) []string {
	cols := 0
	for _, row := range all {
		if len(row) > cols {
			cols = len(row)
		}
	}
	widths := make([]int, cols)
	for col := 0; col < cols; col++ {
		for _, row := range all {
			if col < len(row) {
				w := utf16Len(row[col])
				if w > widths[col] {
					widths[col] = w
				}
			}
		}
	}
	lines := make([]string, len(all))
	for r, row := range all {
		cells := make([]string, cols)
		for col, width := range widths {
			cell := ""
			if col < len(row) {
				cell = row[col]
			}
			cells[col] = cell + strings.Repeat(" ", width-utf16Len(cell))
		}
		lines[r] = strings.TrimRight(strings.Join(cells, "  "), " \t")
	}
	return lines
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		r1, _ := utf16.EncodeRune(r)
		if r1 == 0xfffd {
			n++
		} else {
			n += 2
		}
	}
	return n
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
