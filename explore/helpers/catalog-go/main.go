package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"

	catalog "github.com/Hebilicious/acidcat/packages/catalog/go"
)

type request struct {
	Spec spec `json:"spec"`
}

type spec struct {
	Title        string           `json:"title"`
	Description  string           `json:"description"`
	Targets      []targetSpec     `json:"targets"`
	Types        []typeSpec       `json:"types"`
	Capabilities []capabilitySpec `json:"capabilities"`
	Events       []eventSpec      `json:"events"`
}

type targetSpec struct {
	Name        string         `json:"name"`
	Surfaces    []string       `json:"surfaces"`
	Description string         `json:"description"`
	Options     map[string]any `json:"options"`
}

type typeSpec struct {
	Name   string         `json:"name"`
	Schema map[string]any `json:"schema"`
}

type failureSpec struct {
	Tag    string         `json:"tag"`
	Schema map[string]any `json:"schema"`
}

type capabilitySpec struct {
	ID          string         `json:"id"`
	Description string         `json:"description"`
	Audience    []string       `json:"audience"`
	Input       map[string]any `json:"input"`
	Output      map[string]any `json:"output"`
	Failures    []failureSpec  `json:"failures"`
	ReadOnly    bool           `json:"readOnly"`
	Destructive *bool          `json:"destructive"`
	Idempotent  *bool          `json:"idempotent"`
	State       map[string]any `json:"state"`
}

type eventSpec struct {
	ID          string         `json:"id"`
	Description string         `json:"description"`
	Audience    []string       `json:"audience"`
	Input       map[string]any `json:"input"`
	Payload     map[string]any `json:"payload"`
}

type response struct {
	OK       bool   `json:"ok"`
	Rendered string `json:"rendered,omitempty"`
	Error    string `json:"error,omitempty"`
}

func build(s spec) (string, error) {
	c := catalog.New(s.Title, s.Description)
	for _, t := range s.Targets {
		c.Target(t.Name, catalog.Target{
			Surfaces:    t.Surfaces,
			Description: t.Description,
			Options:     t.Options,
		})
	}
	for _, ty := range s.Types {
		c.Type(ty.Name, ty.Schema)
	}
	for _, capSpec := range s.Capabilities {
		var failures map[string]catalog.Schema
		if len(capSpec.Failures) > 0 {
			failures = make(map[string]catalog.Schema, len(capSpec.Failures))
			for _, f := range capSpec.Failures {
				failures[f.Tag] = f.Schema
			}
		}
		c.Capability(capSpec.ID, catalog.Capability{
			Description: capSpec.Description,
			Audience:    capSpec.Audience,
			Input:       capSpec.Input,
			Output:      capSpec.Output,
			Failures:    failures,
			ReadOnly:    capSpec.ReadOnly,
			Destructive: capSpec.Destructive,
			Idempotent:  capSpec.Idempotent,
			State:       capSpec.State,
		})
	}
	for _, ev := range s.Events {
		c.Event(ev.ID, catalog.Event{
			Description: ev.Description,
			Audience:    ev.Audience,
			Input:       ev.Input,
			Payload:     ev.Payload,
		})
	}
	return c.Render()
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
	enc := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			_ = enc.Encode(response{OK: false, Error: err.Error()})
			continue
		}
		rendered, err := build(req.Spec)
		if err != nil {
			_ = enc.Encode(response{OK: false, Error: err.Error()})
			continue
		}
		_ = enc.Encode(response{OK: true, Rendered: rendered})
	}
	if err := scanner.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "scan error: %v\n", err)
		os.Exit(1)
	}
}
