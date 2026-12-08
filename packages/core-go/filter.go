package acidcat

import "slices"

type FilterOp string

const (
	FilterOneOf  FilterOp = "="
	FilterNoneOf FilterOp = "!="
)

func (FilterOp) AcidCatSchema() map[string]any {
	return map[string]any{"enum": []any{"=", "!="}}
}

func Keeps[T comparable](op FilterOp, values []T, value T) bool {
	return slices.Contains(values, value) == (op == FilterOneOf)
}

func KeepsList[T comparable](op FilterOp, values []T, items []T) bool {
	found := false
	for _, item := range items {
		if slices.Contains(values, item) {
			found = true
			break
		}
	}
	return found == (op == FilterOneOf)
}
