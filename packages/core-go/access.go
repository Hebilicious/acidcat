package acidcat

import (
	"slices"
	"sync"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

type Guard[C any] func(C) *CallFailure

type authorization[C any] struct {
	names  []string
	scopes map[string]Guard[C]
	guards map[string][]Guard[C]
}

func (a *App[C]) Scopes(names ...string) *App[C] {
	a.auth.names = append([]string{}, names...)
	return a
}

func (a *App[C]) Scope(name string, resolve Guard[C]) *App[C] {
	if a.auth.scopes == nil {
		a.auth.scopes = make(map[string]Guard[C])
	}
	a.auth.scopes[name] = resolve
	return a
}

func (a *App[C]) Guard(id string, guards ...Guard[C]) *App[C] {
	if a.auth.guards == nil {
		a.auth.guards = make(map[string][]Guard[C])
	}
	a.auth.guards[id] = append(a.auth.guards[id], guards...)
	return a
}

func (s *Session[C]) authorize(id string, access any) *CallFailure {
	if failure := s.checkAccess(access); failure != nil {
		return failure
	}
	for _, guard := range s.app.auth.guards[id] {
		if failure := guard(s.context); failure != nil {
			return failure
		}
	}
	return nil
}

func (s *Session[C]) checkAccess(access any) *CallFailure {
	denied := func() *CallFailure { return NewCallFailure(KindForbidden, "Access denied.") }
	switch value := access.(type) {
	case nil:
		if s.app.auth.names == nil {
			return nil
		}
	case string:
		if value == facts.PublicAccess {
			return nil
		}
		resolve := s.app.auth.scopes[value]
		if resolve == nil || !slices.Contains(s.app.auth.names, value) {
			return denied()
		}
		load, _ := s.scopeCache.LoadOrStore(value, sync.OnceValue(func() *CallFailure { return resolve(s.context) }))
		if failure := load.(func() *CallFailure)(); failure != nil {
			copy := *failure
			return &copy
		}
		return nil
	case map[string]any:
		if len(value) != 1 {
			return denied()
		}
		if all, ok := value["all"].([]any); ok && len(all) > 0 {
			for _, child := range all {
				if failure := s.checkAccess(child); failure != nil {
					return failure
				}
			}
			return nil
		}
		if choices, ok := value["any"].([]any); ok && len(choices) > 0 {
			var failure *CallFailure
			for _, child := range choices {
				result := s.checkAccess(child)
				if result == nil {
					return nil
				}
				if failure == nil || result.Kind == KindUnauthenticated {
					failure = result
				}
			}
			return failure
		}
	}
	return denied()
}
