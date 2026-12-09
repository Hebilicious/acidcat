package acidcat_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type inspectInput struct {
	File string `json:"file"`
	Keep bool   `json:"keep,omitempty"`
}

type inspectOutput struct {
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256,omitempty"`
}

type attachmentUnavailable struct{}

func (attachmentUnavailable) FailureTag() string { return acidcat.AttachmentFailureTag }

type produceInput struct {
	Text      string `json:"text"`
	MediaType string `json:"mediaType,omitempty"`
}

type produceOutput struct {
	File string `json:"file"`
}

func buildAttachmentApp(t *testing.T) *acidcat.Application[struct{}] {
	t.Helper()
	handleSchema := map[string]any{
		"type":      "string",
		"minLength": 1,
		"maxLength": 128,
		"format":    "acidcat-attachment",
	}
	inspect := acidcat.NewCapability[struct{}, inspectInput, inspectOutput, attachmentUnavailable](
		"files.inspect",
		"Inspect an attachment.",
	).
		Audience("app", "api", "cli", "mcp").
		InputSchema(map[string]any{
			"type": "object",
			"properties": map[string]any{
				"file": handleSchema,
				"keep": map[string]any{"type": "boolean"},
			},
			"required":             []any{"file"},
			"additionalProperties": false,
		}).
		OutputSchema(map[string]any{
			"type": "object",
			"properties": map[string]any{
				"name":      map[string]any{"type": "string"},
				"mediaType": map[string]any{"type": "string"},
				"size":      map[string]any{"type": "integer", "minimum": 0},
				"sha256":    map[string]any{"type": "string"},
			},
			"required":             []any{"name", "mediaType", "size"},
			"additionalProperties": false,
		}).
		FailureSchemas(map[string]map[string]any{
			"AttachmentUnavailable": {
				"type":                 "object",
				"properties":           map[string]any{"_tag": map[string]any{"const": "AttachmentUnavailable"}},
				"required":             []any{"_tag"},
				"additionalProperties": false,
			},
		}).
		Run(func(ctx context.Context, input inspectInput, call *acidcat.Call[struct{}, attachmentUnavailable]) (inspectOutput, error) {
			att, err := call.Attachments().Get(ctx, input.File)
			if err != nil {
				return inspectOutput{}, err
			}
			if att == nil {
				return inspectOutput{}, call.Fail(attachmentUnavailable{})
			}
			data, err := att.ReadAll()
			if err != nil {
				return inspectOutput{}, err
			}
			if input.Keep {
				if _, err := call.Attachments().Keep(ctx, input.File); err != nil {
					return inspectOutput{}, err
				}
			}
			return inspectOutput{
				Name:      att.Name,
				MediaType: att.MediaType,
				Size:      int64(len(data)),
				SHA256:    att.SHA256,
			}, nil
		})

	produce := acidcat.NewCapability[struct{}, produceInput, produceOutput, acidcat.NoFailure](
		"files.produce",
		"Produce an attachment.",
	).
		Audience("app", "api", "cli", "mcp").
		InputSchema(map[string]any{
			"type": "object",
			"properties": map[string]any{
				"text":      map[string]any{"type": "string"},
				"mediaType": map[string]any{"type": "string"},
			},
			"required":             []any{"text"},
			"additionalProperties": false,
		}).
		OutputSchema(map[string]any{
			"type": "object",
			"properties": map[string]any{
				"file": handleSchema,
			},
			"required":             []any{"file"},
			"additionalProperties": false,
		}).
		Run(func(ctx context.Context, input produceInput, call *acidcat.Call[struct{}, acidcat.NoFailure]) (produceOutput, error) {
			mt := input.MediaType
			if mt == "" {
				mt = "text/plain"
			}
			meta, err := call.Attachments().Put(ctx, acidcat.AttachmentPutInput{
				Name:      "out.txt",
				MediaType: mt,
				Body:      strings.NewReader(input.Text),
			})
			if err != nil {
				return produceOutput{}, err
			}
			return produceOutput{File: meta.Handle}, nil
		})

	app, err := acidcat.NewApp[struct{}]().
		Title("Files").
		Target("app", "go").
		Target("api", "http").
		Target("cli", "cli").
		Target("mcp", "mcp").
		Capability(inspect).
		Capability(produce).
		Build()
	if err != nil {
		t.Fatalf("build app failed: %v", err)
	}
	return app
}

type chunkedReader struct {
	chunks [][]byte
	index  int
}

func (r *chunkedReader) Read(p []byte) (int, error) {
	if r.index >= len(r.chunks) {
		return 0, io.EOF
	}
	n := copy(p, r.chunks[r.index])
	r.index++
	return n, nil
}

type streamingAuditStore struct {
	reads   atomic.Int64
	mu      sync.Mutex
	records map[string]struct {
		owner string
		meta  acidcat.AttachmentMeta
		data  []byte
	}
}

func newStreamingAuditStore() *streamingAuditStore {
	return &streamingAuditStore{
		records: map[string]struct {
			owner string
			meta  acidcat.AttachmentMeta
			data  []byte
		}{},
	}
}

func (s *streamingAuditStore) Put(_ context.Context, input acidcat.StorePutInput) (acidcat.AttachmentMeta, error) {
	buf := make([]byte, 16)
	var collected bytes.Buffer
	h := sha256.New()
	for {
		n, err := input.Body.Read(buf)
		if n > 0 {
			s.reads.Add(1)
			collected.Write(buf[:n])
			h.Write(buf[:n])
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return acidcat.AttachmentMeta{}, err
		}
	}
	digest := hex.EncodeToString(h.Sum(nil))
	handle := fmt.Sprintf("custom-%d", s.reads.Load())
	meta := acidcat.AttachmentMeta{
		Handle:    handle,
		Name:      input.Name,
		MediaType: input.MediaType,
		Size:      int64(collected.Len()),
		ETag:      fmt.Sprintf("%q", digest),
		SHA256:    digest,
	}
	s.mu.Lock()
	s.records[handle] = struct {
		owner string
		meta  acidcat.AttachmentMeta
		data  []byte
	}{owner: input.Owner, meta: meta, data: collected.Bytes()}
	s.mu.Unlock()
	return meta, nil
}

func (s *streamingAuditStore) Get(_ context.Context, handle, owner string) (*acidcat.Attachment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[handle]
	if !ok || rec.owner != owner {
		return nil, nil
	}
	return &acidcat.Attachment{
		AttachmentMeta: rec.meta,
		Body:           io.NopCloser(bytes.NewReader(rec.data)),
	}, nil
}

func (s *streamingAuditStore) Head(_ context.Context, handle, owner string) (*acidcat.AttachmentMeta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[handle]
	if !ok || rec.owner != owner {
		return nil, nil
	}
	meta := rec.meta
	return &meta, nil
}

func (s *streamingAuditStore) Keep(_ context.Context, _, _ string) (bool, error) {
	return true, nil
}

func (s *streamingAuditStore) Delete(_ context.Context, handle, owner string, _ bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec, ok := s.records[handle]; ok && rec.owner == owner {
		delete(s.records, handle)
	}
	return nil
}

func TestStreamingStoreAndSessionLifecycle(t *testing.T) {
	ctx := context.Background()
	app := buildAttachmentApp(t)
	custom := newStreamingAuditStore()

	s1 := acidcat.OpenSession(app, "app", struct{}{}, acidcat.WithAttachmentStore(custom))
	meta, err := s1.Attachments().Put(ctx, acidcat.AttachmentPutInput{
		Name:      "m31.fits",
		MediaType: "application/fits",
		Body:      &chunkedReader{chunks: [][]byte{[]byte("FITS-"), []byte("HEADER-"), []byte("DATA")}},
	})
	if err != nil {
		t.Fatalf("put failed: %v", err)
	}
	if custom.reads.Load() != 3 {
		t.Fatalf("expected 3 streamed chunks, got %d", custom.reads.Load())
	}
	if meta.Size != 16 {
		t.Fatalf("expected size 16, got %d", meta.Size)
	}

	s2 := acidcat.OpenSession(app, "app", struct{}{}, acidcat.WithAttachmentStore(custom))
	denied := s2.Invoke(ctx, "files.inspect", map[string]any{"file": meta.Handle})
	if denied.Kind != acidcat.OutcomeFailure {
		t.Fatalf("expected failure for cross-session handle, got %+v", denied)
	}
	s2.Close()
	s1.Close()

	mem := acidcat.NewMemoryAttachmentStore()
	sess := acidcat.OpenSession(app, "app", struct{}{}, acidcat.WithAttachmentStore(mem))
	unkept, err := sess.Attachments().Put(ctx, acidcat.AttachmentPutInput{Name: "temp.bin", Body: strings.NewReader("temp")})
	if err != nil {
		t.Fatal(err)
	}
	kept, err := sess.Attachments().Put(ctx, acidcat.AttachmentPutInput{Name: "stay.bin", Body: strings.NewReader("stay")})
	if err != nil {
		t.Fatal(err)
	}
	res := sess.Invoke(ctx, "files.inspect", map[string]any{"file": kept.Handle, "keep": true})
	if res.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected inspect value, got %+v", res)
	}
	prod := sess.Invoke(ctx, "files.produce", map[string]any{"text": "output-data"})
	if prod.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected produce value, got %+v", prod)
	}
	outHandle := prod.Value.(map[string]any)["file"].(string)
	if err := sess.Attachments().Release(ctx, outHandle); err != nil {
		t.Fatal(err)
	}
	if head, _ := sess.Attachments().Head(ctx, outHandle); head == nil {
		t.Fatalf("provider-owned handle should survive client release")
	}

	sess.Close()
	if head, _ := sess.Attachments().Head(ctx, unkept.Handle); head != nil {
		t.Fatalf("unkept handle should be released on Close")
	}
	if head, _ := sess.Attachments().Head(ctx, kept.Handle); head == nil {
		t.Fatalf("kept handle should survive Close")
	}
	if head, _ := sess.Attachments().Head(ctx, outHandle); head == nil {
		t.Fatalf("output handle should survive Close")
	}
}
