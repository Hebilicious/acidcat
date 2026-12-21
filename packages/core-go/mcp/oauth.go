package mcp

import (
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type OAuth struct {
	Resource             string
	AuthorizationServers []string
}

type discovery struct {
	path      string
	metadata  map[string]any
	challenge string
	scopes    map[string]string
}

func httpsURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "?#") {
		panic("give an HTTPS URL without credentials, query or fragment")
	}
	return u
}

func collectScopes(access any, names map[string]bool) bool {
	switch expr := access.(type) {
	case string:
		if expr != facts.PublicAccess {
			names[expr] = true
		}
	case map[string]any:
		_, alternatives := expr["any"]
		for _, list := range expr {
			children, _ := list.([]any)
			for _, child := range children {
				if collectScopes(child, names) {
					alternatives = true
				}
			}
		}
		return alternatives
	}
	return false
}

func newDiscovery(o OAuth, catalog map[string]any) *discovery {
	u := httpsURL(o.Resource)
	if len(o.AuthorizationServers) == 0 {
		panic("give at least one authorization server")
	}
	for _, issuer := range o.AuthorizationServers {
		httpsURL(issuer)
	}
	path := facts.MCPOAuthPath + strings.TrimSuffix(u.EscapedPath(), "/")
	d := &discovery{path: path, metadata: map[string]any{"resource": o.Resource, "authorization_servers": slices.Clone(o.AuthorizationServers)}, challenge: `Bearer resource_metadata="https://` + u.Host + path + `"`, scopes: map[string]string{}}
	declared, _ := catalog["scopes"].([]any)
	valid := regexp.MustCompile(`^[A-Za-z0-9._:-]+$`)
	ordered := func(names map[string]bool) []string {
		var result []string
		for _, n := range declared {
			name, _ := n.(string)
			if names[name] {
				if !valid.MatchString(name) {
					panic("invalid OAuth scope")
				}
				result = append(result, name)
			}
		}
		return result
	}
	used := map[string]bool{}
	for _, member := range []string{"capabilities", "events"} {
		operations, _ := catalog[member].(map[string]any)
		for id, operation := range operations {
			entry, _ := operation.(map[string]any)
			names := map[string]bool{}
			alternatives := collectScopes(entry["access"], names)
			for name := range names {
				used[name] = true
			}
			if !alternatives {
				key := id
				if member == "capabilities" {
					key = toolName(id)
				}
				d.scopes[key] = strings.Join(ordered(names), " ")
			}
		}
	}
	if supported := ordered(used); len(supported) > 0 {
		d.metadata["scopes_supported"] = supported
	}
	return d
}

func (d *discovery) serve(w http.ResponseWriter, r *http.Request) bool {
	if d == nil || (r.URL.EscapedPath() != facts.MCPOAuthPath && r.URL.EscapedPath() != d.path) {
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	switch r.Method {
	case http.MethodGet:
		remote.WriteJSON(w, 200, d.metadata)
	case http.MethodOptions:
		w.WriteHeader(204)
	default:
		w.WriteHeader(405)
	}
	return true
}

func (d *discovery) refuse(w http.ResponseWriter, r *http.Request, f *remote.Refusal) {
	if d == nil || f.Status != 401 {
		f.Write(w)
		return
	}
	value := d.challenge
	if scope := d.scopes[r.Header.Get("Mcp-Name")]; scope != "" {
		value += `, scope="` + scope + `"`
	}
	copy := *f
	copy.Headers = slices.DeleteFunc(slices.Clone(f.Headers), func(h remote.Header) bool { return strings.EqualFold(h.Name, "WWW-Authenticate") })
	copy.Header("WWW-Authenticate", value).Write(w)
}
