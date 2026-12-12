package mcp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type PrincipalFunc func(http.Header) (string, bool)

type Options struct {
	CORS           remote.CORS
	Name           string
	Version        string
	Instructions   string
	TextOnly       bool
	AllowedOrigins []string
	Target         string
	MaximumBytes   int
	Heartbeat      time.Duration
	BufferLimit    int
	Handshake      *bool
	Poll           PollOptions
	Principal      PrincipalFunc
	Webhooks       *WebhookOptions
	OAuth          *OAuth
	ServerCard     *ServerCard
	DisableCard    bool
	Attachments    *AttachmentsOptions
}

func NewOptions(name, version string) Options {
	handshake := true
	return Options{
		Name:         name,
		Version:      version,
		Target:       "mcp",
		MaximumBytes: remote.DefaultMaximumBytes,
		Heartbeat:    remote.Keepalive,
		BufferLimit:  acidcat.DefaultBufferLimit,
		Handshake:    &handshake,
		Poll:         DefaultPollOptions(),
		ServerCard:   &ServerCard{},
	}
}

func normalizeOptions(opts Options) Options {
	if opts.Target == "" {
		opts.Target = "mcp"
	}
	if opts.MaximumBytes <= 0 {
		opts.MaximumBytes = remote.DefaultMaximumBytes
	}
	if opts.Heartbeat <= 0 {
		opts.Heartbeat = remote.Keepalive
	}
	if opts.BufferLimit <= 0 {
		opts.BufferLimit = acidcat.DefaultBufferLimit
	}
	if opts.Handshake == nil {
		h := true
		opts.Handshake = &h
	}
	opts.Poll = normalizePollOptions(opts.Poll)
	if opts.DisableCard {
		opts.ServerCard = nil
	} else if opts.ServerCard == nil {
		opts.ServerCard = &ServerCard{}
	}
	return opts
}

type Surface[C any] struct {
	app          *acidcat.Application[C]
	context      remote.Contexts[C]
	options      Options
	instructions string
	skills       []*acidcat.ServedSkill
	leases       *pollLeases
	webhooks     *webhooks
	oauth        *discovery
	card         *card
	principal    func(C) (string, bool)
	onResponse   remote.ResponseHook[C]
}

func NewSurface[C any](app *acidcat.Application[C], appCtx C, options Options) *Surface[C] {
	return newSurfaceWithContexts(app, remote.SharedContext(appCtx), options)
}

func WithRequestContext[C any](app *acidcat.Application[C], makeCtx remote.RequestContextFunc[C], options Options) *Surface[C] {
	return newSurfaceWithContexts(app, remote.PerRequestContext(makeCtx), options)
}

func (s *Surface[C]) PrincipalFromContext(resolve func(C) (string, bool)) *Surface[C] {
	copied := *s
	copied.principal = resolve
	return &copied
}

func (s *Surface[C]) OnResponse(hook remote.ResponseHook[C]) *Surface[C] {
	copied := *s
	copied.onResponse = hook
	return &copied
}

func newSurfaceWithContexts[C any](app *acidcat.Application[C], contexts remote.Contexts[C], options Options) *Surface[C] {
	opts := normalizeOptions(options)
	skills, err := app.ResolveSkills(opts.Target)
	if err != nil {
		panic(err.Error())
	}
	instructions := opts.Instructions
	if instructions == "" {
		instructions = app.Description()
	}
	publishes := opts.Webhooks != nil && (len(opts.Webhooks.SigningKeys) > 0 || len(opts.Webhooks.EgressIPRanges) > 0)
	if opts.ServerCard == nil && publishes {
		panic("webhook signing keys and egress ranges need a Server Card, because a receiver gets them only from the card: turn the Server Card on, or remove the signing keys and the egress ranges")
	}
	var wh *webhooks
	if opts.Webhooks != nil {
		wh = newWebhooks(*opts.Webhooks)
	}
	var oauth *discovery
	if opts.OAuth != nil {
		oauth = newDiscovery(*opts.OAuth, app.TargetCatalog(opts.Target))
		if opts.ServerCard != nil {
			card := *opts.ServerCard
			if card.URL != "" && card.URL != opts.OAuth.Resource {
				panic("the Server Card URL must match the OAuth resource")
			}
			card.URL = opts.OAuth.Resource
			opts.ServerCard = &card
		}
	}
	var c *card
	if opts.ServerCard != nil {
		c = newCard(opts.ServerCard, cardServer{
			name:         opts.Name,
			version:      opts.Version,
			descriptions: []string{app.Description(), opts.Instructions, opts.Name},
			handshake:    *opts.Handshake,
		}, wh)
	}
	return &Surface[C]{
		app:          app,
		context:      contexts,
		options:      opts,
		instructions: instructions,
		skills:       skills,
		leases:       newPollLeases(opts.Poll),
		webhooks:     wh,
		card:         c,
		oauth:        oauth,
	}
}

func (s *Surface[C]) Close() {
	s.leases.close()
	if s.webhooks != nil {
		s.webhooks.close()
	}
}

func (s *Surface[C]) hasAttachments() bool {
	return s.options.Attachments != nil && s.options.Attachments.Store != nil
}

func (s *Surface[C]) openSession(appCtx C, owner string) *acidcat.Session[C] {
	opts := []acidcat.SessionOption{acidcat.WithBufferLimit(s.options.BufferLimit)}
	if s.hasAttachments() {
		if owner == "" {
			owner = "default"
		}
		opts = append(
			opts,
			acidcat.WithAttachmentStore(s.options.Attachments.Store),
			acidcat.WithAttachmentOwner(owner),
			acidcat.WithReleaseAttachmentsOnClose(false),
		)
	}
	return acidcat.OpenSession(s.app, s.options.Target, appCtx, opts...)
}

func (s *Surface[C]) openPollSession(appCtx C, owner string, transferred *bool, release func()) func() (pollSession, func()) {
	return func() (pollSession, func()) {
		*transferred = true
		sess := s.openSession(appCtx, owner)
		return sess, func() {
			sess.Close()
			release()
		}
	}
}

func (s *Surface[C]) meta() map[string]any {
	return serverInfoMeta(s.options.Name, s.options.Version)
}

type rpcMessage struct {
	hasID       bool
	id          any
	method      string
	params      map[string]any
	hasMetaVer  bool
	metaVersion any
}

func readRPCMessage(body any) rpcMessage {
	obj, ok := body.(map[string]any)
	if !ok {
		return rpcMessage{params: map[string]any{}}
	}
	msg := rpcMessage{params: map[string]any{}}
	if rawID, exists := obj["id"]; exists {
		msg.hasID = true
		switch rawID.(type) {
		case string, float64:
			msg.id = rawID
		default:
			msg.id = nil
		}
	}
	if m, ok := obj["method"].(string); ok {
		msg.method = m
	}
	if p, ok := obj["params"].(map[string]any); ok {
		msg.params = p
		if meta, ok := p["_meta"].(map[string]any); ok {
			if mv, exists := meta[protocolVerKey]; exists {
				msg.hasMetaVer = true
				msg.metaVersion = mv
			}
		}
	}
	return msg
}

func (s *Surface[C]) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if s.oauth.serve(w, r) {
		return
	}
	if isCardRequest(r) {
		if s.card != nil {
			s.card.respond(w, r)
			return
		}
		if r.Method == http.MethodGet {
			remote.WriteEmpty(w, http.StatusNotFound)
			return
		}
	}

	if remote.HandleCORSPreflight(w, r, s.options.AllowedOrigins, facts.MCPCORSAllowMethods, facts.MCPCORSDefaultAllowHeaders, s.options.CORS) {
		return
	}
	remote.ApplyCORSHeaders(w, r, s.options.AllowedOrigins, s.options.CORS)

	rules := remote.Rules{
		Methods:        []string{http.MethodPost},
		AllowedOrigins: s.options.AllowedOrigins,
		MaximumBytes:   s.options.MaximumBytes,
	}
	text, rej := remote.ReadRequest(r, rules)
	if rej != remote.RejectionNone {
		writeMCPRejected(w, rej)
		return
	}
	var body any
	if err := json.Unmarshal([]byte(text), &body); err != nil {
		writeMCPRejected(w, remote.RejectionNotUTF8)
		return
	}
	appCtx, release, refusal := s.context.Open(r)
	if refusal != nil {
		s.oauth.refuse(w, r, refusal)
		return
	}
	transferred := false
	defer func() {
		if !transferred {
			release()
		}
	}()
	w = remote.WrapResponseWriter(w, r, appCtx, s.onResponse, s.options.AllowedOrigins, s.options.CORS)

	var principalPtr *string
	owner := "default"
	var p string
	var ok bool
	if s.principal != nil {
		p, ok = s.principal(appCtx)
	} else if s.options.Principal != nil {
		p, ok = s.options.Principal(r.Header)
	}
	if ok {
		principalPtr = &p
		if p != "" {
			owner = p
		}
	}

	msg := readRPCMessage(body)
	verHeader := r.Header.Get("MCP-Protocol-Version")
	isHandshake := false
	if verHeader == "" {
		mvStr, _ := msg.metaVersion.(string)
		isHandshake = mvStr != ProtocolVersion
	} else {
		isHandshake = slices.Contains(HandshakeVersions, verHeader)
	}
	if *s.options.Handshake && isHandshake {
		s.handleHandshake(w, r, msg, appCtx, owner)
		return
	}

	var id any
	if msg.hasID {
		id = msg.id
	}
	if verHeader == "" {
		writeRPC(w, http.StatusBadRequest, id, nil, newRPCError(codeHeaderMismatch, "MCP-Protocol-Version header is required"))
		return
	}
	if verHeader != ProtocolVersion {
		writeRPC(w, http.StatusBadRequest, id, nil, newRPCError(-32022, fmt.Sprintf("Unsupported protocol version %s", verHeader)).withData(map[string]any{
			"supported": []string{ProtocolVersion},
		}))
		return
	}
	if !msg.hasID {
		w.Header().Set("Content-Type", "application/json")
		remote.WriteEmpty(w, http.StatusOK)
		return
	}
	if !msg.hasMetaVer {
		writeRPC(w, http.StatusBadRequest, id, nil, invalidParamsError("Required request metadata is missing"))
		return
	}
	if mvStr, ok := msg.metaVersion.(string); !ok || mvStr != verHeader {
		writeRPC(w, http.StatusBadRequest, id, nil, newRPCError(codeHeaderMismatch, "MCP-Protocol-Version header does not match request metadata"))
		return
	}

	session := s.openSession(appCtx, owner)
	defer session.Close()

	schema := inputSchemaFor(session, msg.method, msg.params)
	if reason := headerMismatch(r.Header, msg.method, msg.params, schema); reason != "" {
		writeRPC(w, http.StatusBadRequest, id, nil, newRPCError(codeHeaderMismatch, reason))
		return
	}

	complete := func(result map[string]any, isList bool) {
		answer := map[string]any{
			"_meta":      s.meta(),
			"resultType": "complete",
		}
		if isList {
			answer["ttlMs"] = 0
			answer["cacheScope"] = "private"
		}
		for k, v := range result {
			answer[k] = v
		}
		writeRPC(w, http.StatusOK, id, answer, nil)
	}

	events := servesEvents(session)
	switch msg.method {
	case "server/discover":
		result := map[string]any{
			"supportedVersions": []string{ProtocolVersion},
			"capabilities":      serverCapabilities(session, s.skills, false, s.hasAttachments()),
		}
		if s.instructions != "" {
			result["instructions"] = s.instructions
		}
		complete(result, true)
	case "tools/list":
		complete(map[string]any{"tools": listTools(session, s.options.TextOnly)}, true)
	case "tools/call":
		res, rpcErr := callTool(r.Context(), session, msg.params, s.options.TextOnly)
		if rpcErr != nil {
			writeRPC(w, http.StatusOK, id, nil, rpcErr)
			return
		}
		complete(res, false)
	case "events/list":
		if !events {
			writeMethodNotFound(w, id, msg.method)
			return
		}
		complete(map[string]any{"events": listEvents(session, s.webhooks != nil)}, true)
	case "events/stream":
		if !events || id == nil {
			writeMethodNotFound(w, id, msg.method)
			return
		}
		remote.CloseWithServer(r.Context(), session)
		stream, rpcErr := startEventStream(r.Context(), session, id, msg.params, s.meta(), s.options.Heartbeat)
		if rpcErr != nil {
			writeRPC(w, http.StatusOK, id, nil, rpcErr)
			return
		}
		defer stream.close()

		w.Header().Set("Content-Type", facts.SSEMediaType)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		if flusher != nil {
			flusher.Flush()
		}
		for {
			messages, ok := stream.next(r.Context())
			if !ok {
				return
			}
			for _, m := range messages {
				raw, _ := json.Marshal(m)
				if _, err := w.Write([]byte(remote.SSEMessage("", "", string(raw)))); err != nil {
					return
				}
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
	case "events/poll", "events/subscribe", "events/unsubscribe":
		if !events {
			writeMethodNotFound(w, id, msg.method)
			return
		}
		var (
			result map[string]any
			rpcErr *rpcError
		)
		switch {
		case msg.method == "events/poll":
			result, rpcErr = s.leases.poll(r.Context(), principalPtr, msg.params, s.openPollSession(appCtx, owner, &transferred, release))
		case s.webhooks == nil:
			rpcErr = unsupportedWebhookError()
		case principalPtr == nil:
			rpcErr = newRPCError(codeForbidden, "Forbidden")
		case msg.method == "events/subscribe":
			result, rpcErr = s.webhooks.subscribe(r.Context(), *principalPtr, msg.params, s.openPollSession(appCtx, owner, &transferred, release))
		default:
			result, rpcErr = s.webhooks.unsubscribe(*principalPtr, msg.params)
		}
		if rpcErr != nil {
			writeRPC(w, http.StatusOK, id, nil, rpcErr)
			return
		}
		complete(result, false)
	default:
		if msg.method == "resources/read" && s.hasAttachments() {
			if uri, ok := msg.params["uri"].(string); ok && isAttachmentURI(uri) {
				res, rpcErr := readAttachmentResource(r.Context(), uri, s.options.Attachments.Store, owner, s.options.Attachments.maxReadBytes())
				if rpcErr != nil {
					writeRPC(w, http.StatusOK, id, nil, rpcErr)
					return
				}
				complete(res, false)
				return
			}
		}
		if result, rpcErr, handled := answerSkill(s.skills, msg.method, msg.params); handled {
			if rpcErr != nil {
				writeRPC(w, http.StatusOK, id, nil, rpcErr)
				return
			}
			complete(result, true)
			return
		}
		if msg.method == "resources/list" && s.hasAttachments() {
			complete(map[string]any{"resources": []any{}}, true)
			return
		}
		writeMethodNotFound(w, id, msg.method)
	}
}

func (s *Surface[C]) handleHandshake(w http.ResponseWriter, r *http.Request, msg rpcMessage, appCtx C, owner string) {
	if !msg.hasID {
		remote.WriteEmpty(w, http.StatusAccepted)
		return
	}
	session := s.openSession(appCtx, owner)
	defer session.Close()

	switch msg.method {
	case "initialize":
		offered, _ := msg.params["protocolVersion"].(string)
		version := HandshakeVersions[0]
		if slices.Contains(HandshakeVersions, offered) {
			version = offered
		}
		result := map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": s.options.Name, "version": s.options.Version},
		}
		if s.instructions != "" {
			result["instructions"] = s.instructions
		}
		writeRPC(w, http.StatusOK, msg.id, result, nil)
	case "ping":
		writeRPC(w, http.StatusOK, msg.id, map[string]any{}, nil)
	case "tools/list":
		writeRPC(w, http.StatusOK, msg.id, map[string]any{"tools": listTools(session, s.options.TextOnly)}, nil)
	case "tools/call":
		res, rpcErr := callTool(r.Context(), session, msg.params, s.options.TextOnly)
		writeRPC(w, http.StatusOK, msg.id, res, rpcErr)
	case "resources/list":
		if s.hasAttachments() {
			writeRPC(w, http.StatusOK, msg.id, map[string]any{"resources": []any{}}, nil)
			return
		}
		writeRPC(w, http.StatusOK, msg.id, nil, newRPCError(codeMethodNotFound, fmt.Sprintf("Method not found: %s", msg.method)))
	case "resources/read":
		if s.hasAttachments() {
			if uri, ok := msg.params["uri"].(string); ok && isAttachmentURI(uri) {
				res, rpcErr := readAttachmentResource(r.Context(), uri, s.options.Attachments.Store, owner, s.options.Attachments.maxReadBytes())
				writeRPC(w, http.StatusOK, msg.id, res, rpcErr)
				return
			}
		}
		writeRPC(w, http.StatusOK, msg.id, nil, newRPCError(codeMethodNotFound, fmt.Sprintf("Method not found: %s", msg.method)))
	default:
		writeRPC(w, http.StatusOK, msg.id, nil, newRPCError(codeMethodNotFound, fmt.Sprintf("Method not found: %s", msg.method)))
	}
}

func writeRPC(w http.ResponseWriter, status int, id any, result any, err *rpcError) {
	remote.WriteJSON(w, status, rpcResponse(id, result, err))
}

func writeMethodNotFound(w http.ResponseWriter, id any, method string) {
	writeRPC(w, http.StatusNotFound, id, nil, newRPCError(codeMethodNotFound, fmt.Sprintf("Method not found: %s", method)))
}

func writeMCPRejected(w http.ResponseWriter, rej remote.Rejection) {
	w.Header().Set("Cache-Control", "no-store")
	if rej == remote.RejectionMethod {
		w.Header().Set("Allow", "POST")
	}
	code, hasCode := rej.RPCCode()
	if !hasCode {
		remote.WriteEmpty(w, rej.Status())
		return
	}
	msg := "The request body is not UTF-8 JSON."
	if rej == remote.RejectionTooLarge {
		msg = "The request body is too large."
	}
	writeRPC(w, rej.Status(), nil, nil, newRPCError(code, msg))
}
