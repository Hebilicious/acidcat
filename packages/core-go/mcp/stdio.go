package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type StdioOptions struct {
	Name         string
	Version      string
	Instructions string
	TextOnly     bool
	Target       string
	Heartbeat    time.Duration
	BufferLimit  int
	Poll         PollOptions
	Attachments  *AttachmentsOptions
	// Ctx stops the server before its input ends, for example the context of the call of a capability that serves MCP.
	// A read of the input that is in progress then goes on until it returns, and the server drops what it reads.
	Ctx context.Context
}

func NewStdioOptions(name, version string) StdioOptions {
	return StdioOptions{
		Name:        name,
		Version:     version,
		Target:      "mcp",
		Heartbeat:   remote.Keepalive,
		BufferLimit: acidcat.DefaultBufferLimit,
		Poll:        DefaultPollOptions(),
	}
}

func normalizeStdioOptions(opts StdioOptions) StdioOptions {
	if opts.Target == "" {
		opts.Target = "mcp"
	}
	if opts.Heartbeat <= 0 {
		opts.Heartbeat = remote.Keepalive
	}
	if opts.BufferLimit <= 0 {
		opts.BufferLimit = acidcat.DefaultBufferLimit
	}
	opts.Poll = normalizePollOptions(opts.Poll)
	if opts.Ctx == nil {
		opts.Ctx = context.Background()
	}
	return opts
}

func ServeStdio[C any](app *acidcat.Application[C], appCtx C, options StdioOptions) {
	RunStdio(app, appCtx, options, os.Stdin, os.Stdout)
}

func RunStdio[C any](app *acidcat.Application[C], appCtx C, options StdioOptions, input io.Reader, output io.Writer) {
	opts := normalizeStdioOptions(options)
	skills, err := app.ResolveSkills(opts.Target)
	if err != nil {
		panic(err.Error())
	}
	sessionOpts := []acidcat.SessionOption{acidcat.WithBufferLimit(opts.BufferLimit)}
	if opts.Attachments != nil && opts.Attachments.Store != nil {
		sessionOpts = append(sessionOpts, acidcat.WithAttachmentStore(opts.Attachments.Store))
	}
	session := acidcat.OpenSession(app, opts.Target, appCtx, sessionOpts...)
	instructions := opts.Instructions
	if instructions == "" {
		instructions = app.Description()
	}

	outCh := make(chan string, 64)
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		for line := range outCh {
			if _, err := io.WriteString(output, line); err != nil {
				return
			}
		}
	}()

	srv := &stdioServer[C]{
		app:          app,
		appCtx:       appCtx,
		session:      session,
		skills:       skills,
		leases:       newPollLeases(opts.Poll),
		instructions: instructions,
		options:      opts,
		outCh:        outCh,
		calls:        map[string]context.CancelFunc{},
		streams:      map[string]context.CancelFunc{},
		listens:      map[string]any{},
		listed:       availableIDsKey(session),
	}

	changes := session.AvailabilityChanges()
	announcerDone := make(chan struct{})
	go func() {
		defer close(announcerDone)
		for range changes {
			srv.announce()
		}
	}()

	lines := readLines(opts.Ctx, input)
	for reading := true; reading && opts.Ctx.Err() == nil; {
		select {
		case <-opts.Ctx.Done():
		case line, open := <-lines:
			if open {
				srv.receive(line)
			}
			reading = open
		}
	}

	srv.leases.close()
	srv.mu.Lock()
	clear(srv.listens)
	for _, cancel := range srv.calls {
		cancel()
	}
	for _, cancel := range srv.streams {
		cancel()
	}
	srv.mu.Unlock()
	session.Close()
	<-announcerDone
	srv.tasks.Wait()
	close(outCh)
	<-writerDone
}

type contextReader struct {
	ctx   context.Context
	input io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.input.Read(p)
}

func readLines(ctx context.Context, input io.Reader) <-chan string {
	lines := make(chan string)
	go func() {
		defer close(lines)
		reader := bufio.NewReader(contextReader{ctx, input})
		for {
			line, err := reader.ReadString('\n')
			if ctx.Err() != nil {
				return
			}
			if len(line) > 0 {
				select {
				case lines <- line:
				case <-ctx.Done():
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	return lines
}

func availableIDsKey[C any](session *acidcat.Session[C]) string {
	var ids []string
	for _, id := range session.CapabilityIDs() {
		if avail, ok := session.Availability(id); ok && avail.Available {
			ids = append(ids, id)
		}
	}
	return strings.Join(ids, "\n")
}

type stdioServer[C any] struct {
	app          *acidcat.Application[C]
	appCtx       C
	session      *acidcat.Session[C]
	skills       []*acidcat.ServedSkill
	leases       *pollLeases
	instructions string
	options      StdioOptions
	outCh        chan string
	mu           sync.Mutex
	calls        map[string]context.CancelFunc
	streams      map[string]context.CancelFunc
	listens      map[string]any
	listed       string
	initialized  atomic.Bool
	tasks        sync.WaitGroup
}

func (s *stdioServer[C]) send(msg any) {
	raw, err := json.Marshal(msg)
	if err != nil {
		return
	}
	s.outCh <- string(raw) + "\n"
}

func (s *stdioServer[C]) answer(id any, result any, err *rpcError) {
	s.send(rpcResponse(id, result, err))
}

func (s *stdioServer[C]) reject(err *rpcError) {
	s.tasks.Add(1)
	go func() {
		defer s.tasks.Done()
		s.answer(nil, nil, err)
	}()
}

func idKey(id any) string {
	raw, _ := json.Marshal(id)
	return string(raw)
}

func (s *stdioServer[C]) receive(line string) {
	if strings.TrimSpace(line) == "" {
		return
	}
	var body any
	if err := json.Unmarshal([]byte(line), &body); err != nil {
		s.reject(newRPCError(-32700, "The line is not JSON."))
		return
	}
	obj, ok := body.(map[string]any)
	if !ok {
		msg := "A message must be a JSON object."
		if _, isArr := body.([]any); isArr {
			msg = "JSON-RPC batches are not supported."
		}
		s.reject(newRPCError(-32600, msg))
		return
	}
	rawID, hasID := obj["id"]
	var id any
	if hasID {
		switch rawID.(type) {
		case string, float64:
			id = rawID
		default:
			id = nil
		}
	}
	params, _ := obj["params"].(map[string]any)
	if params == nil {
		params = map[string]any{}
	}
	method, hasMethod := obj["method"].(string)
	if !hasMethod {
		if !hasID {
			s.reject(newRPCError(-32600, "A message must have a method."))
		}
		return
	}
	if !hasID {
		s.handleNotification(method, params)
		return
	}

	reqCtx, cancel := context.WithCancel(context.Background())
	key := idKey(id)
	if id != nil {
		s.mu.Lock()
		switch method {
		case "tools/call":
			s.calls[key] = cancel
		case "events/stream":
			s.streams[key] = cancel
		}
		s.mu.Unlock()
	}

	s.tasks.Add(1)
	go func() {
		defer s.tasks.Done()
		defer cancel()
		s.handleRequest(reqCtx, id, method, params)
		if id != nil {
			s.mu.Lock()
			switch method {
			case "tools/call":
				delete(s.calls, key)
			case "events/stream":
				delete(s.streams, key)
			}
			s.mu.Unlock()
		}
	}()
}

func (s *stdioServer[C]) handleNotification(method string, params map[string]any) {
	if method != "notifications/cancelled" {
		return
	}
	reqID, exists := params["requestId"]
	if !exists {
		return
	}
	switch reqID.(type) {
	case string, float64:
	default:
		return
	}
	key := idKey(reqID)
	s.mu.Lock()
	if cancel, ok := s.calls[key]; ok {
		cancel()
	}
	if cancel, ok := s.streams[key]; ok {
		cancel()
	}
	delete(s.listens, key)
	s.mu.Unlock()
}

func (s *stdioServer[C]) hasAttachments() bool {
	return s.options.Attachments != nil && s.options.Attachments.Store != nil
}

func (s *stdioServer[C]) openPollSession() func() (pollSession, func()) {
	return func() (pollSession, func()) {
		opts := []acidcat.SessionOption{acidcat.WithBufferLimit(s.options.BufferLimit)}
		if s.hasAttachments() {
			opts = append(
				opts,
				acidcat.WithAttachmentStore(s.options.Attachments.Store),
				acidcat.WithAttachmentOwner(s.session.AttachmentOwner()),
				acidcat.WithReleaseAttachmentsOnClose(false),
			)
		}
		sess := acidcat.OpenSession(s.app, s.options.Target, s.appCtx, opts...)
		return sess, sess.Close
	}
}

func (s *stdioServer[C]) handleRequest(ctx context.Context, id any, method string, params map[string]any) {
	var metaVersion any
	modern := false
	if meta, ok := params["_meta"].(map[string]any); ok {
		if mv, exists := meta[protocolVerKey]; exists {
			metaVersion = mv
			modern = true
		}
	}
	supported := []string{ProtocolVersion, HandshakeVersions[0], HandshakeVersions[1]}

	switch method {
	case "initialize":
		s.handleInitialize(id, params)
		return
	case "ping":
		s.answer(id, map[string]any{}, nil)
		return
	}

	if modern {
		if mvStr, ok := metaVersion.(string); !ok || mvStr != ProtocolVersion {
			raw, _ := json.Marshal(metaVersion)
			s.answer(id, nil, newRPCError(-32022, fmt.Sprintf("Unsupported protocol version %s", string(raw))).withData(map[string]any{
				"supported": supported,
			}))
			return
		}
	}

	meta := serverInfoMeta(s.options.Name, s.options.Version)
	complete := func(result map[string]any, isList bool) map[string]any {
		if !modern {
			return result
		}
		answer := map[string]any{
			"_meta":      meta,
			"resultType": "complete",
		}
		if isList {
			answer["ttlMs"] = 0
			answer["cacheScope"] = "private"
		}
		for k, v := range result {
			answer[k] = v
		}
		return answer
	}

	switch method {
	case "server/discover":
		res := map[string]any{
			"supportedVersions": supported,
			"capabilities":      serverCapabilities(s.session, s.skills, true, s.hasAttachments()),
		}
		if s.instructions != "" {
			res["instructions"] = s.instructions
		}
		s.answer(id, complete(res, true), nil)
		return
	case "subscriptions/listen":
		s.handleListen(id, params)
		return
	case "tools/list":
		s.answer(id, complete(map[string]any{"tools": listTools(s.session, s.options.TextOnly)}, true), nil)
		return
	case "tools/call":
		res, rpcErr := callTool(ctx, s.session, params, s.options.TextOnly)
		if ctx.Err() == nil {
			if rpcErr != nil {
				s.answer(id, nil, rpcErr)
			} else {
				s.answer(id, complete(res, false), nil)
			}
		}
		return
	}

	if modern && servesEvents(s.session) {
		switch method {
		case "events/list":
			s.answer(id, complete(map[string]any{"events": listEvents(s.session, false)}, true), nil)
			return
		case "events/poll":
			res, rpcErr := s.leases.poll(ctx, nil, params, s.openPollSession())
			if rpcErr != nil {
				s.answer(id, nil, rpcErr)
			} else {
				s.answer(id, complete(res, false), nil)
			}
			return
		case "events/subscribe", "events/unsubscribe":
			s.answer(id, nil, unsupportedWebhookError())
			return
		case "events/stream":
			if id != nil {
				s.handleStream(ctx, id, params, meta)
				return
			}
		}
	}

	if method == "resources/read" && s.hasAttachments() {
		if uri, ok := params["uri"].(string); ok && isAttachmentURI(uri) {
			res, rpcErr := readAttachmentResource(ctx, uri, s.options.Attachments.Store, s.session.AttachmentOwner(), s.options.Attachments.maxReadBytes())
			if rpcErr != nil {
				s.answer(id, nil, rpcErr)
			} else {
				s.answer(id, complete(res, false), nil)
			}
			return
		}
	}

	if modern {
		if res, rpcErr, handled := answerSkill(s.skills, method, params); handled {
			if rpcErr != nil {
				s.answer(id, nil, rpcErr)
			} else {
				s.answer(id, complete(res, true), nil)
			}
			return
		}
	}

	if method == "resources/list" && s.hasAttachments() {
		s.answer(id, complete(map[string]any{"resources": []any{}}, true), nil)
		return
	}

	s.answer(id, nil, newRPCError(codeMethodNotFound, fmt.Sprintf("Method not found: %s", method)))
}

func (s *stdioServer[C]) handleStream(ctx context.Context, id any, params map[string]any, meta map[string]any) {
	if ctx.Err() != nil {
		return
	}
	stream, rpcErr := startEventStream(ctx, s.session, id, params, meta, s.options.Heartbeat)
	if rpcErr != nil {
		s.answer(id, nil, rpcErr)
		return
	}
	defer stream.close()

	for {
		messages, ok := stream.next(ctx)
		if !ok || ctx.Err() != nil {
			return
		}
		for _, msg := range messages {
			if ctx.Err() != nil {
				return
			}
			s.send(msg)
		}
	}
}

func (s *stdioServer[C]) handleInitialize(id any, params map[string]any) {
	offered, _ := params["protocolVersion"].(string)
	version := HandshakeVersions[0]
	if slices.Contains(HandshakeVersions, offered) {
		version = offered
	}
	res := map[string]any{
		"protocolVersion": version,
		"capabilities":    map[string]any{"tools": map[string]any{"listChanged": true}},
		"serverInfo":      map[string]any{"name": s.options.Name, "version": s.options.Version},
	}
	if s.instructions != "" {
		res["instructions"] = s.instructions
	}
	s.answer(id, res, nil)
	s.initialized.Store(true)
}

func (s *stdioServer[C]) handleListen(id any, params map[string]any) {
	notifs, _ := params["notifications"].(map[string]any)
	wantTools, _ := notifs["toolsListChanged"].(bool)
	tools := wantTools && id != nil
	ackNotifs := map[string]any{}
	if tools {
		ackNotifs["toolsListChanged"] = true
	}
	s.send(map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/subscriptions/acknowledged",
		"params": map[string]any{
			"_meta":         map[string]any{subIDKey: id},
			"notifications": ackNotifs,
		},
	})
	if tools {
		s.mu.Lock()
		s.listens[idKey(id)] = id
		s.mu.Unlock()
	}
}

func (s *stdioServer[C]) announce() {
	next := availableIDsKey(s.session)
	s.mu.Lock()
	if s.listed == next {
		s.mu.Unlock()
		return
	}
	s.listed = next
	listens := make([]any, 0, len(s.listens))
	for _, id := range s.listens {
		listens = append(listens, id)
	}
	s.mu.Unlock()

	if s.initialized.Load() {
		s.send(map[string]any{
			"jsonrpc": "2.0",
			"method":  "notifications/tools/list_changed",
			"params":  map[string]any{},
		})
	}
	for _, id := range listens {
		s.send(map[string]any{
			"jsonrpc": "2.0",
			"method":  "notifications/tools/list_changed",
			"params": map[string]any{
				"_meta": map[string]any{subIDKey: id},
			},
		})
	}
}
