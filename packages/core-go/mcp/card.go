package mcp

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/idna"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type ServerCard struct {
	Name        string
	Description string
	URL         string
}

func NamedServerCard(name string) *ServerCard {
	return &ServerCard{Name: name}
}

type cardServer struct {
	name         string
	version      string
	descriptions []string
	handshake    bool
}

type givenURL struct {
	text string
	host string
}

type card struct {
	name        string
	serverName  string
	version     string
	description string
	url         *givenURL
	versions    []string
	webhooks    map[string]any
}

const fallbackNamespace = "local"

func isCardName(name string) bool {
	ns, short, ok := strings.Cut(name, "/")
	if !ok {
		return false
	}
	count := utf8.RuneCountInString(name)
	if count < facts.MCPServerCardNameMinLength || count > facts.MCPServerCardNameMaxLength {
		return false
	}
	if ns == "" || short == "" {
		return false
	}
	for i := 0; i < len(ns); i++ {
		b := ns[i]
		if !((b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '.' || b == '-') {
			return false
		}
	}
	for i := 0; i < len(short); i++ {
		b := short[i]
		if !((b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '.' || b == '_' || b == '-') {
			return false
		}
	}
	return true
}

func isVersionRange(version string) bool {
	text := strings.TrimSpace(version)
	if text == "" {
		return false
	}
	if strings.ContainsAny(text[:1], "^~<>=") || strings.Contains(text, "||") {
		return true
	}
	prevSpace := false
	for _, r := range text {
		if prevSpace && r == '-' {
			return true
		}
		prevSpace = unicode.IsSpace(r)
	}
	release := text
	if idx := strings.IndexAny(text, "-+"); idx >= 0 {
		release = text[:idx]
	}
	for part := range strings.SplitSeq(release, ".") {
		if part == "x" || part == "X" || part == "*" {
			return true
		}
	}
	return false
}

func defaultCardName(host, serverName string) string {
	var b strings.Builder
	count := 0
	for _, r := range serverName {
		if count >= facts.MCPServerCardNamePartMaxLength {
			break
		}
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
		count++
	}
	server := b.String()
	if server == "" {
		server = "mcp"
	}
	return cardNamespace(host) + "/" + server
}

func cardNamespace(host string) string {
	if strings.HasPrefix(host, "[") {
		return fallbackNamespace
	}
	withoutPort := host
	if idx := strings.LastIndexByte(host, ':'); idx >= 0 {
		port := host[idx+1:]
		if port != "" && allDigits(port) {
			withoutPort = host[:idx]
		}
	}
	hostname := strings.ToLower(strings.TrimSuffix(withoutPort, "."))
	if hostname == "" {
		return fallbackNamespace
	}
	parts := strings.Split(hostname, ".")
	last := parts[len(parts)-1]
	if last != "" && allDigits(last) {
		return fallbackNamespace
	}
	slices.Reverse(parts)
	reversed := strings.Join(parts, ".")
	var b strings.Builder
	for _, r := range reversed {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	ns := b.String()
	if len(ns) >= facts.MCPServerCardNamePartMaxLength {
		return fallbackNamespace
	}
	return ns
}

func defaultCardDescription(texts []string) string {
	text := "MCP server"
	for _, candidate := range texts {
		if candidate != "" {
			text = candidate
			break
		}
	}
	if utf8.RuneCountInString(text) <= facts.MCPServerCardDescriptionMaxLength {
		return text
	}
	runes := []rune(text)
	return string(runes[:facts.MCPServerCardDescriptionMaxLength-1]) + "…"
}

func asciiHost(host string) (string, bool) {
	if host == "" {
		return "", false
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		ip := net.ParseIP(host[1 : len(host)-1])
		if ip == nil {
			return "", false
		}
		return "[" + ip.String() + "]", true
	}
	if parsed, ok := parseIPv4Number(host); ok {
		return parsed, true
	}
	if strings.ContainsAny(host, "% /\\") {
		return "", false
	}
	ascii, err := idna.Lookup.ToASCII(host)
	if err != nil || ascii == "" {
		return "", false
	}
	return strings.ToLower(ascii), true
}

func parseIPv4Number(host string) (string, bool) {
	// WHATWG URL parser normalizes numeric IPv4 forms like 0x7f.1 -> 127.0.0.1.
	parts := strings.Split(host, ".")
	if len(parts) == 0 || len(parts) > 4 {
		return "", false
	}
	var nums []uint64
	for _, p := range parts {
		if p == "" {
			return "", false
		}
		base := 10
		s := p
		if strings.HasPrefix(s, "0x") || strings.HasPrefix(s, "0X") {
			base = 16
			s = s[2:]
		} else if len(s) > 1 && s[0] == '0' {
			base = 8
			s = s[1:]
		}
		if s == "" {
			nums = append(nums, 0)
			continue
		}
		v, err := strconv.ParseUint(s, base, 64)
		if err != nil {
			return "", false
		}
		nums = append(nums, v)
	}
	for i := 0; i < len(nums)-1; i++ {
		if nums[i] > 255 {
			return "", false
		}
	}
	last := nums[len(nums)-1]
	shift := uint(4 - len(nums))
	maxLast := uint64(1)<<(8*(shift+1)) - 1
	if last > maxLast {
		return "", false
	}
	var ip uint32
	for i := 0; i < len(nums)-1; i++ {
		ip |= uint32(nums[i]) << uint(24-8*i)
	}
	ip |= uint32(last)
	return fmt.Sprintf("%d.%d.%d.%d", byte(ip>>24), byte(ip>>16), byte(ip>>8), byte(ip)), true
}

func httpHost(rawURL string) (string, bool) {
	for _, r := range rawURL {
		if unicode.IsSpace(r) {
			return "", false
		}
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", false
	}
	rawHost := parsed.Host
	if rawHost == "" {
		return "", false
	}
	host := rawHost
	if strings.HasPrefix(rawHost, "[") {
		if end := strings.IndexByte(rawHost, ']'); end >= 0 {
			host = rawHost[:end+1]
		}
	} else if h, _, err := net.SplitHostPort(rawHost); err == nil {
		host = h
	}
	return asciiHost(host)
}

func newCard(cfg *ServerCard, srv cardServer, wh *webhooks) *card {
	if cfg.Name != "" && !isCardName(cfg.Name) {
		panic(fmt.Sprintf(
			"the name of the Server Card %q must have %d to %d characters and the form namespace/name, with the characters a-z, A-Z, 0-9, . and - in the namespace, and a-z, A-Z, 0-9, ., _ and - in the name",
			cfg.Name, facts.MCPServerCardNameMinLength, facts.MCPServerCardNameMaxLength,
		))
	}
	if cfg.Description != "" && utf8.RuneCountInString(cfg.Description) > facts.MCPServerCardDescriptionMaxLength {
		panic(fmt.Sprintf("the description of the Server Card must have 1 to %d characters", facts.MCPServerCardDescriptionMaxLength))
	}
	if utf8.RuneCountInString(srv.version) > facts.MCPServerCardVersionMaxLength {
		panic(fmt.Sprintf("the version of a server with a Server Card must have %d characters or fewer", facts.MCPServerCardVersionMaxLength))
	}
	if isVersionRange(srv.version) {
		panic(fmt.Sprintf("the version of a server with a Server Card %q must be one version, not a range such as ^1.2.3, >=1.2.3 or 1.x", srv.version))
	}
	var given *givenURL
	if cfg.URL != "" {
		host, ok := httpHost(cfg.URL)
		if !ok {
			panic(fmt.Sprintf("the URL of the Server Card %q must be an absolute http or https URL with a host", cfg.URL))
		}
		given = &givenURL{text: cfg.URL, host: host}
	}
	versions := []string{ProtocolVersion}
	if srv.handshake {
		versions = append(versions, HandshakeVersions...)
	}
	desc := cfg.Description
	if desc == "" {
		desc = defaultCardDescription(srv.descriptions)
	}
	var whInfo map[string]any
	if wh != nil {
		whInfo = wh.cardInfo()
	}
	return &card{
		name:        cfg.Name,
		serverName:  srv.name,
		version:     srv.version,
		description: desc,
		url:         given,
		versions:    versions,
		webhooks:    whInfo,
	}
}

func isCardRequest(r *http.Request) bool {
	return strings.HasSuffix(r.URL.Path, facts.MCPServerCardPath)
}

func (c *card) urlAndHost(r *http.Request) (string, string) {
	if c.url != nil {
		return c.url.text, c.url.host
	}
	path := strings.TrimSuffix(r.URL.Path, facts.MCPServerCardPath)
	if path == "" {
		path = "/"
	}
	scheme := "http"
	if r.URL.Scheme != "" {
		scheme = r.URL.Scheme
	} else if r.TLS != nil {
		scheme = "https"
	}
	rawHost := r.Host
	if rawHost == "" {
		rawHost = r.URL.Host
	}
	if rawHost == "" {
		return scheme + "://" + path, ""
	}
	hostOnly := rawHost
	port := ""
	if strings.HasPrefix(rawHost, "[") {
		if end := strings.IndexByte(rawHost, ']'); end >= 0 {
			hostOnly = rawHost[:end+1]
			if end+1 < len(rawHost) && rawHost[end+1] == ':' {
				port = rawHost[end+2:]
			}
		}
	} else if h, p, err := net.SplitHostPort(rawHost); err == nil {
		hostOnly = h
		port = p
	}
	// If Host header has non-UTF8 / latin-1 bytes, interpret via ISO-8859-1 like Rust/WHATWG.
	if !utf8.ValidString(hostOnly) {
		runes := make([]rune, len(hostOnly))
		for i := 0; i < len(hostOnly); i++ {
			runes[i] = rune(hostOnly[i])
		}
		hostOnly = string(runes)
	}
	ascii, ok := asciiHost(hostOnly)
	if !ok {
		return scheme + "://" + path, ""
	}
	authority := ascii
	if port != "" && !((scheme == "http" && port == "80") || (scheme == "https" && port == "443")) {
		authority = ascii + ":" + port
	}
	return scheme + "://" + authority + path, ascii
}

func (c *card) body(r *http.Request) string {
	serverURL, host := c.urlAndHost(r)
	name := c.name
	if name == "" {
		name = defaultCardName(host, c.serverName)
	}
	remoteObj := map[string]any{
		"type":                      "streamable-http",
		"url":                       serverURL,
		"supportedProtocolVersions": c.versions,
	}
	if c.webhooks != nil {
		remoteObj["extensionsInfo"] = map[string]any{
			eventsExtension: map[string]any{
				"webhooks": c.webhooks,
			},
		}
	}
	doc := map[string]any{
		"$schema":     facts.MCPServerCardSchema,
		"name":        name,
		"version":     c.version,
		"description": c.description,
		"remotes":     []any{remoteObj},
	}
	raw, _ := json.Marshal(doc)
	return string(raw)
}

func (c *card) respond(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		body := c.body(r)
		sum := sha256.Sum256([]byte(body))
		etag := `"` + hex.EncodeToString(sum[:16]) + `"`
		matches := false
		for _, raw := range r.Header.Values("If-None-Match") {
			for tag := range strings.SplitSeq(raw, ",") {
				trimmed := strings.TrimSpace(tag)
				if trimmed == etag || trimmed == "*" {
					matches = true
					break
				}
			}
		}
		setCardCORS(w.Header())
		w.Header().Set("ETag", etag)
		if matches {
			remote.WriteEmpty(w, http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", facts.MCPServerCardMediaType)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(body))
	case http.MethodOptions:
		setCardCORS(w.Header())
		remote.WriteEmpty(w, http.StatusNoContent)
	default:
		w.Header().Set("Allow", "GET, OPTIONS")
		remote.WriteEmpty(w, http.StatusMethodNotAllowed)
	}
}

func setCardCORS(h http.Header) {
	for _, hdr := range facts.MCPServerCardCORSHeaders {
		h.Set(hdr.Name, hdr.Value)
	}
	h.Set("Cache-Control", facts.MCPServerCardCacheControl)
}

func allDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}
