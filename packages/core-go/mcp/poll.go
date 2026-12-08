package mcp

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type PollOptions struct {
	Lease       time.Duration
	BufferLimit int
	MaxEvents   uint64
	NextPollMs  uint64
}

func DefaultPollOptions() PollOptions {
	return PollOptions{
		Lease:       300 * time.Second,
		BufferLimit: 1000,
		MaxEvents:   100,
		NextPollMs:  2000,
	}
}

func normalizePollOptions(opts PollOptions) PollOptions {
	if opts.Lease <= 0 {
		opts.Lease = 300 * time.Second
	}
	if opts.BufferLimit <= 0 {
		opts.BufferLimit = 1000
	}
	if opts.MaxEvents == 0 {
		opts.MaxEvents = 100
	}
	if opts.NextPollMs == 0 {
		opts.NextPollMs = 2000
	}
	return opts
}

type pollEntry struct {
	position   uint64
	occurrence acidcat.Occurrence
	provider   *string
}

type pollLease struct {
	id            string
	key           string
	startProvider *string
	mu            sync.Mutex
	entries       []pollEntry
	newest        uint64
	lastProvider  *string
	failure       *string
	deadline      time.Time
	ended         chan struct{}
	endOnce       sync.Once
}

func (l *pollLease) stop() {
	l.endOnce.Do(func() {
		close(l.ended)
	})
}

func (l *pollLease) cursorOfLocked(position uint64) string {
	var provider *string
	if position == 0 {
		provider = l.startProvider
	} else if position >= l.newest {
		provider = l.lastProvider
	} else {
		for _, entry := range l.entries {
			if entry.position == position {
				provider = entry.provider
				break
			}
		}
	}
	return encodePollCursor(l.id, position, provider)
}

type pollLeases struct {
	options  PollOptions
	mu       sync.Mutex
	leases   map[string]*pollLease
	starting *keyGates
	closed   chan struct{}
	closeOne sync.Once
}

func newPollLeases(opts PollOptions) *pollLeases {
	return &pollLeases{
		options:  normalizePollOptions(opts),
		leases:   map[string]*pollLease{},
		starting: newKeyGates(),
		closed:   make(chan struct{}),
	}
}

func (p *pollLeases) isClosed() bool {
	select {
	case <-p.closed:
		return true
	default:
		return false
	}
}

func (p *pollLeases) close() {
	p.closeOne.Do(func() {
		close(p.closed)
		p.mu.Lock()
		all := make([]*pollLease, 0, len(p.leases))
		for k, l := range p.leases {
			all = append(all, l)
			delete(p.leases, k)
		}
		p.mu.Unlock()
		for _, l := range all {
			l.stop()
		}
	})
}

func (p *pollLeases) endLease(lease *pollLease) {
	lease.stop()
	p.mu.Lock()
	if cur, ok := p.leases[lease.key]; ok && cur == lease {
		delete(p.leases, lease.key)
	}
	p.mu.Unlock()
}

func (p *pollLeases) poll(ctx context.Context, principal *string, params map[string]any, open func() (pollSession, func())) (map[string]any, *rpcError) {
	read, err := parseSubscriptionParams(params)
	if err != nil {
		return nil, err
	}
	maxEvents := p.options.MaxEvents
	if rawMax, exists := params["maxEvents"]; exists {
		f, ok := rawMax.(float64)
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) || f < 1 || math.Trunc(f) != f {
			return nil, invalidParamsError("maxEvents must be a positive integer.")
		}
		maxEvents = uint64(f)
	}

	var principalVal any
	if principal != nil {
		principalVal = *principal
	}
	key := canonicalJSON([]any{principalVal, read.name, read.input})
	unlock := p.starting.lock(key)
	defer unlock()

	p.mu.Lock()
	lease := p.leases[key]
	p.mu.Unlock()

	if lease != nil {
		lease.mu.Lock()
		failure := lease.failure
		lease.mu.Unlock()
		if failure != nil {
			p.endLease(lease)
			return nil, newRPCError(codeInternal, *failure)
		}
	}

	var decodedLeaseID string
	var decodedPos uint64
	var decodedProvider *string
	hasDecoded := false
	if read.hasCursor {
		decodedLeaseID, decodedPos, decodedProvider, hasDecoded = decodePollCursor(read.cursor)
	}

	if lease == nil {
		var provider *string
		if hasDecoded {
			provider = decodedProvider
		}
		var maxAgeOpt *float64
		if provider != nil || read.maxAge.kind == maxAgeInvalid {
			maxAgeOpt = read.maxAge.subscribeOption()
		}
		started, startErr := p.startLease(ctx, key, read.name, read.input, provider, maxAgeOpt, open)
		if startErr != nil {
			return nil, startErr
		}
		started.mu.Lock()
		cursor := started.cursorOfLocked(0)
		started.mu.Unlock()
		return p.pollResult([]any{}, cursor, read.hasCursor && started.startProvider == nil, false), nil
	}

	if read.maxAge.kind == maxAgeInvalid {
		return nil, invalidParamsError("maxAgeMs must be an integer that is 0 or more.")
	}

	lease.mu.Lock()
	defer lease.mu.Unlock()
	lease.deadline = time.Now().Add(p.options.Lease)

	if !read.hasCursor {
		cursor := lease.cursorOfLocked(lease.newest)
		return p.pollResult([]any{}, cursor, false, false), nil
	}

	if hasDecoded && decodedLeaseID == lease.id {
		oldest := lease.newest + 1
		if len(lease.entries) > 0 {
			oldest = lease.entries[0].position
		}
		var oldestMinusOne uint64
		if oldest > 0 {
			oldestMinusOne = oldest - 1
		}
		older := decodedPos < oldestMinusOne

		var available []pollEntry
		for _, entry := range lease.entries {
			if entry.position > decodedPos {
				available = append(available, entry)
			}
		}
		hasMore := uint64(len(available)) > maxEvents
		selected := available
		if hasMore {
			selected = available[:maxEvents]
		}
		truncated := older
		events := make([]any, 0, len(selected))
		for _, entry := range selected {
			if entry.occurrence.Truncated {
				truncated = true
			}
			events = append(events, entry.occurrence.ToJSONWithoutTruncated())
		}
		cursor := read.cursor
		if len(selected) > 0 {
			cursor = lease.cursorOfLocked(selected[len(selected)-1].position)
		}
		return p.pollResult(events, cursor, truncated, hasMore), nil
	}

	cursor := lease.cursorOfLocked(lease.newest)
	return p.pollResult([]any{}, cursor, true, false), nil
}

type pollSession interface {
	OpenSubscription(ctx context.Context, id string, input any, options acidcat.SubscribeOptions) (*acidcat.Occurrences, *acidcat.CallFailure)
}

func (p *pollLeases) startLease(
	ctx context.Context,
	key string,
	name string,
	input any,
	provider *string,
	maxAgeMs *float64,
	open func() (pollSession, func()),
) (*pollLease, *rpcError) {
	sess, closeSess := open()
	cursorStr := ""
	if provider != nil {
		cursorStr = *provider
	}
	occurrences, cf := sess.OpenSubscription(ctx, name, input, acidcat.SubscribeOptions{
		Cursor:   cursorStr,
		MaxAgeMs: maxAgeMs,
	})
	if cf != nil {
		closeSess()
		return nil, subscribeError(cf)
	}

	lease := &pollLease{
		id:            randomUUID(),
		key:           key,
		startProvider: provider,
		lastProvider:  provider,
		deadline:      time.Now().Add(p.options.Lease),
		ended:         make(chan struct{}),
	}

	p.mu.Lock()
	if p.isClosed() {
		p.mu.Unlock()
		occurrences.Cancel()
		closeSess()
		return nil, newRPCError(codeInternal, "The server is closing.")
	}
	if prev, exists := p.leases[key]; exists {
		prev.stop()
	}
	p.leases[key] = lease
	p.mu.Unlock()

	limit := p.options.BufferLimit
	if limit < 1 {
		limit = 1
	}

	go func() {
		defer closeSess()
		defer occurrences.Cancel()
		readCtx, readCancel := context.WithCancel(context.Background())
		defer readCancel()
		go func() {
			select {
			case <-lease.ended:
				readCancel()
			case <-readCtx.Done():
			}
		}()

		for {
			occ, ok, err := occurrences.Next(readCtx)
			select {
			case <-lease.ended:
				return
			default:
			}
			lease.mu.Lock()
			if err != nil {
				msg := err.Error()
				if cf, ok := err.(*acidcat.CallFailure); ok {
					msg = cf.Message
				}
				lease.failure = &msg
				lease.mu.Unlock()
				return
			}
			if !ok {
				lease.mu.Unlock()
				return
			}
			if occ.Cursor != "" {
				c := occ.Cursor
				lease.lastProvider = &c
			}
			lease.newest++
			var provCopy *string
			if lease.lastProvider != nil {
				c := *lease.lastProvider
				provCopy = &c
			}
			lease.entries = append(lease.entries, pollEntry{
				position:   lease.newest,
				occurrence: occ,
				provider:   provCopy,
			})
			if len(lease.entries) > limit {
				lease.entries = lease.entries[1:]
			}
			lease.mu.Unlock()
		}
	}()

	go func() {
		for {
			lease.mu.Lock()
			wait := time.Until(lease.deadline)
			lease.mu.Unlock()
			if wait <= 0 {
				p.endLease(lease)
				return
			}
			timer := time.NewTimer(wait)
			select {
			case <-lease.ended:
				timer.Stop()
				return
			case <-timer.C:
			}
			lease.mu.Lock()
			expired := !time.Now().Before(lease.deadline)
			lease.mu.Unlock()
			if expired {
				p.endLease(lease)
				return
			}
		}
	}()

	return lease, nil
}

func (p *pollLeases) pollResult(events []any, cursor string, truncated bool, hasMore bool) map[string]any {
	return map[string]any{
		"events":     events,
		"cursor":     cursor,
		"truncated":  truncated,
		"hasMore":    hasMore,
		"nextPollMs": p.options.NextPollMs,
	}
}

func encodePollCursor(leaseID string, position uint64, provider *string) string {
	var parts []any
	if provider != nil {
		parts = []any{leaseID, position, *provider}
	} else {
		parts = []any{leaseID, position}
	}
	raw, _ := json.Marshal(parts)
	return "p1." + base64.RawURLEncoding.EncodeToString(raw)
}

func decodePollCursor(cursor string) (string, uint64, *string, bool) {
	encoded, ok := strings.CutPrefix(cursor, "p1.")
	if !ok {
		return "", 0, nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return "", 0, nil, false
	}
	var parts []json.RawMessage
	if err := json.Unmarshal(raw, &parts); err != nil {
		return "", 0, nil, false
	}
	if len(parts) < 2 || len(parts) > 3 {
		return "", 0, nil, false
	}
	var leaseID string
	if err := json.Unmarshal(parts[0], &leaseID); err != nil {
		return "", 0, nil, false
	}
	var pos uint64
	if err := json.Unmarshal(parts[1], &pos); err != nil {
		return "", 0, nil, false
	}
	var provider *string
	if len(parts) == 3 {
		var p string
		if err := json.Unmarshal(parts[2], &p); err != nil {
			return "", 0, nil, false
		}
		provider = &p
	}
	return leaseID, pos, provider, true
}

func randomUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
