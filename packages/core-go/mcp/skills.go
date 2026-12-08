package mcp

import (
	"encoding/json"
	"strings"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

func servesSkills[C any](session *acidcat.Session[C]) bool {
	return len(session.Application().Skills(session.Target())) > 0
}

func answerSkill[C any](session *acidcat.Session[C], method string, params map[string]any) (map[string]any, *rpcError, bool) {
	skills := session.Application().Skills(session.Target())
	if len(skills) == 0 {
		return nil, nil, false
	}
	rawURI, hasURI := params["uri"]
	uriStr, isStrURI := rawURI.(string)

	switch method {
	case "skills/list":
		list := make([]any, 0, len(skills))
		for _, s := range skills {
			list = append(list, skillEntry(s))
		}
		return map[string]any{"skills": list}, nil, true
	case "skills/get":
		if isStrURI {
			for _, s := range skills {
				if s.URI == uriStr {
					return map[string]any{"skill": skillEntry(s)}, nil, true
				}
			}
		}
		return nil, skillNotFound(facts.MCPSkillNotFound, rawURI, hasURI), true
	case "resources/list":
		resources := make([]any, 0)
		for _, s := range skills {
			resources = append(resources, skillResources(s)...)
		}
		return map[string]any{"resources": resources}, nil, true
	case "resources/read":
		if isStrURI {
			for _, s := range skills {
				for _, f := range s.Files {
					if f.URI == uriStr {
						member, content := f.ContentMember()
						item := map[string]any{
							"uri":      f.URI,
							"mimeType": f.MIMEType,
							member:     content,
						}
						return map[string]any{"contents": []any{item}}, nil, true
					}
				}
			}
		}
		return nil, skillNotFound(facts.MCPResourceNotFound, rawURI, hasURI), true
	default:
		return nil, nil, false
	}
}

func skillNotFound(tmpl string, rawURI any, hasURI bool) *rpcError {
	var text string
	if s, ok := rawURI.(string); ok {
		text = s
	} else if !hasURI || rawURI == nil {
		text = "null"
	} else {
		raw, _ := json.Marshal(rawURI)
		text = string(raw)
	}
	return invalidParamsError(strings.ReplaceAll(tmpl, "{uri}", text))
}

func skillEntry(s *acidcat.ServedSkill) map[string]any {
	resources := make([]any, 0, len(s.Files))
	for _, f := range s.Files {
		resources = append(resources, map[string]any{
			"uri":    f.URI,
			"digest": f.Digest,
			"size":   f.Size,
		})
	}
	return map[string]any{
		"uri":         s.URI,
		"frontmatter": s.Frontmatter,
		"resources":   resources,
	}
}

func skillResources(s *acidcat.ServedSkill) []any {
	resources := make([]any, 0, len(s.Files))
	for _, f := range s.Files {
		if f.URI == s.URI {
			resources = append(resources, map[string]any{
				"uri":         f.URI,
				"name":        s.Name,
				"description": s.Description(),
				"mimeType":    f.MIMEType,
				"size":        f.Size,
			})
		} else {
			resources = append(resources, map[string]any{
				"uri":      f.URI,
				"name":     f.Path,
				"mimeType": f.MIMEType,
				"size":     f.Size,
			})
		}
	}
	return resources
}
