package acidcat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const AttachmentFailureTag = facts.AttachmentFailureTag

type AttachmentErrorKind string

const (
	AttachmentErrorTooLarge       AttachmentErrorKind = "too-large"
	AttachmentErrorSHA256Mismatch AttachmentErrorKind = "sha256-mismatch"
	AttachmentErrorStore          AttachmentErrorKind = "store-error"
)

type AttachmentError struct {
	Kind    AttachmentErrorKind
	Message string
}

func (e *AttachmentError) Error() string {
	return e.Message
}

func NewAttachmentError(kind AttachmentErrorKind, message string) *AttachmentError {
	return &AttachmentError{Kind: kind, Message: message}
}

type AttachmentMeta struct {
	Handle    string `json:"handle"`
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
	Size      int64  `json:"size"`
	ETag      string `json:"etag,omitempty"`
	SHA256    string `json:"sha256,omitempty"`
}

type Attachment struct {
	AttachmentMeta
	Body io.ReadCloser
}

func (a *Attachment) ReadAll() ([]byte, error) {
	if a == nil || a.Body == nil {
		return nil, nil
	}
	defer a.Body.Close()
	return io.ReadAll(a.Body)
}

type AttachmentPutInput struct {
	Name           string
	MediaType      string
	Body           io.Reader
	Size           *int64
	MaxBytes       *int64
	ExpectedSHA256 string
}

type StorePutInput struct {
	Owner          string
	Retained       bool
	Name           string
	MediaType      string
	Body           io.Reader
	Size           *int64
	MaxBytes       *int64
	ExpectedSHA256 string
}

type AttachmentStore interface {
	Put(ctx context.Context, input StorePutInput) (AttachmentMeta, error)
	Get(ctx context.Context, handle, owner string) (*Attachment, error)
	Head(ctx context.Context, handle, owner string) (*AttachmentMeta, error)
	Keep(ctx context.Context, handle, owner string) (bool, error)
	Delete(ctx context.Context, handle, owner string, force bool) error
}

type memoryRecord struct {
	owner    string
	retained bool
	meta     AttachmentMeta
	data     []byte
}

type MemoryAttachmentStore struct {
	mu      sync.RWMutex
	records map[string]*memoryRecord
}

func NewMemoryAttachmentStore() *MemoryAttachmentStore {
	return &MemoryAttachmentStore{
		records: map[string]*memoryRecord{},
	}
}

func (s *MemoryAttachmentStore) Put(ctx context.Context, input StorePutInput) (AttachmentMeta, error) {
	if err := ctx.Err(); err != nil {
		return AttachmentMeta{}, err
	}
	if input.MaxBytes != nil && input.Size != nil && *input.Size > *input.MaxBytes {
		return AttachmentMeta{}, NewAttachmentError(
			AttachmentErrorTooLarge,
			fmt.Sprintf("Attachment exceeds maximum size of %d bytes.", *input.MaxBytes),
		)
	}
	expected := strings.TrimSpace(input.ExpectedSHA256)
	if expected != "" {
		if !IsSHA256Hex(expected) {
			return AttachmentMeta{}, NewAttachmentError(
				AttachmentErrorSHA256Mismatch,
				"Expected SHA-256 must be 64 hexadecimal digits.",
			)
		}
		expected = strings.ToLower(expected)
	}

	hasher := sha256.New()
	var buf bytes.Buffer
	var total int64
	reader := input.Body
	if reader == nil {
		reader = bytes.NewReader(nil)
	}
	chunk := make([]byte, 32*1024)
	for {
		if err := ctx.Err(); err != nil {
			return AttachmentMeta{}, err
		}
		n, err := reader.Read(chunk)
		if n > 0 {
			total += int64(n)
			if input.MaxBytes != nil && total > *input.MaxBytes {
				return AttachmentMeta{}, NewAttachmentError(
					AttachmentErrorTooLarge,
					fmt.Sprintf("Attachment exceeds maximum size of %d bytes.", *input.MaxBytes),
				)
			}
			_, _ = hasher.Write(chunk[:n])
			_, _ = buf.Write(chunk[:n])
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			var attErr *AttachmentError
			if errors.As(err, &attErr) {
				return AttachmentMeta{}, attErr
			}
			return AttachmentMeta{}, NewAttachmentError(AttachmentErrorStore, err.Error())
		}
	}

	digest := hex.EncodeToString(hasher.Sum(nil))
	if expected != "" && digest != expected {
		return AttachmentMeta{}, NewAttachmentError(
			AttachmentErrorSHA256Mismatch,
			"Attachment SHA-256 digest does not match X-Attachment-SHA256.",
		)
	}

	handle := newUUIDv4()
	meta := AttachmentMeta{
		Handle:    handle,
		Name:      SanitizeAttachmentName(input.Name),
		MediaType: NormalizeAttachmentMediaType(input.MediaType),
		Size:      total,
		ETag:      fmt.Sprintf("%q", digest),
		SHA256:    digest,
	}
	s.mu.Lock()
	s.records[handle] = &memoryRecord{
		owner:    input.Owner,
		retained: input.Retained,
		meta:     meta,
		data:     buf.Bytes(),
	}
	s.mu.Unlock()
	return meta, nil
}

func (s *MemoryAttachmentStore) Get(ctx context.Context, handle, owner string) (*Attachment, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	rec, ok := s.records[handle]
	if !ok || rec.owner != owner {
		s.mu.RUnlock()
		return nil, nil
	}
	meta := rec.meta
	data := rec.data
	s.mu.RUnlock()
	return &Attachment{
		AttachmentMeta: meta,
		Body:           io.NopCloser(bytes.NewReader(data)),
	}, nil
}

func (s *MemoryAttachmentStore) Head(ctx context.Context, handle, owner string) (*AttachmentMeta, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	rec, ok := s.records[handle]
	if !ok || rec.owner != owner {
		s.mu.RUnlock()
		return nil, nil
	}
	meta := rec.meta
	s.mu.RUnlock()
	return &meta, nil
}

func (s *MemoryAttachmentStore) Keep(ctx context.Context, handle, owner string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[handle]
	if !ok || rec.owner != owner {
		return false, nil
	}
	rec.retained = true
	return true, nil
}

func (s *MemoryAttachmentStore) Delete(ctx context.Context, handle, owner string, force bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[handle]
	if ok && rec.owner == owner && (force || !rec.retained) {
		delete(s.records, handle)
	}
	return nil
}

type attachmentRegistry struct {
	store          AttachmentStore
	owner          string
	releaseOnClose bool
	mu             sync.Mutex
	unretained     map[string]struct{}
}

func newAttachmentRegistry(store AttachmentStore, owner string, releaseOnClose bool) *attachmentRegistry {
	return &attachmentRegistry{
		store:          store,
		owner:          owner,
		releaseOnClose: releaseOnClose,
	}
}

func (r *attachmentRegistry) ensure() (AttachmentStore, string) {
	r.mu.Lock()
	if r.store == nil {
		r.store = NewMemoryAttachmentStore()
	}
	if r.owner == "" {
		r.owner = "session:" + newUUIDv4()
	}
	store, owner := r.store, r.owner
	r.mu.Unlock()
	return store, owner
}

func (r *attachmentRegistry) putWithRetention(ctx context.Context, input AttachmentPutInput, retained bool) (AttachmentMeta, error) {
	store, owner := r.ensure()
	meta, err := store.Put(ctx, StorePutInput{
		Owner:          owner,
		Retained:       retained,
		Name:           SanitizeAttachmentName(input.Name),
		MediaType:      NormalizeAttachmentMediaType(input.MediaType),
		Body:           input.Body,
		Size:           input.Size,
		MaxBytes:       input.MaxBytes,
		ExpectedSHA256: input.ExpectedSHA256,
	})
	if err != nil {
		return AttachmentMeta{}, err
	}
	if !retained && r.releaseOnClose {
		r.mu.Lock()
		if r.unretained == nil {
			r.unretained = map[string]struct{}{}
		}
		r.unretained[meta.Handle] = struct{}{}
		r.mu.Unlock()
	}
	return meta, nil
}

func (r *attachmentRegistry) get(ctx context.Context, handle string) (*Attachment, error) {
	if !IsAttachmentHandle(handle) {
		return nil, nil
	}
	store, owner := r.ensure()
	return store.Get(ctx, handle, owner)
}

func (r *attachmentRegistry) head(ctx context.Context, handle string) (*AttachmentMeta, error) {
	if !IsAttachmentHandle(handle) {
		return nil, nil
	}
	store, owner := r.ensure()
	return store.Head(ctx, handle, owner)
}

func (r *attachmentRegistry) keep(ctx context.Context, handle string) (bool, error) {
	if !IsAttachmentHandle(handle) {
		return false, nil
	}
	store, owner := r.ensure()
	kept, err := store.Keep(ctx, handle, owner)
	if err != nil {
		return false, err
	}
	if kept {
		r.mu.Lock()
		delete(r.unretained, handle)
		r.mu.Unlock()
	}
	return kept, nil
}

func (r *attachmentRegistry) release(ctx context.Context, handle string, force bool) error {
	if !IsAttachmentHandle(handle) {
		return nil
	}
	store, owner := r.ensure()
	if err := store.Delete(ctx, handle, owner, force); err != nil {
		return err
	}
	r.mu.Lock()
	delete(r.unretained, handle)
	r.mu.Unlock()
	return nil
}

func (r *attachmentRegistry) close() {
	if !r.releaseOnClose {
		return
	}
	r.mu.Lock()
	if len(r.unretained) == 0 {
		r.mu.Unlock()
		return
	}
	handles := make([]string, 0, len(r.unretained))
	for h := range r.unretained {
		handles = append(handles, h)
	}
	clear(r.unretained)
	store, owner := r.store, r.owner
	r.mu.Unlock()

	for _, h := range handles {
		_ = store.Delete(context.Background(), h, owner, false)
	}
}

type SessionAttachments struct {
	registry *attachmentRegistry
}

func NewSessionAttachments(store AttachmentStore, owner string) *SessionAttachments {
	return &SessionAttachments{
		registry: newAttachmentRegistry(store, owner, false),
	}
}

func (a *SessionAttachments) Put(ctx context.Context, input AttachmentPutInput) (AttachmentMeta, error) {
	return a.registry.putWithRetention(ctx, input, false)
}

func (a *SessionAttachments) Get(ctx context.Context, handle string) (*Attachment, error) {
	return a.registry.get(ctx, handle)
}

func (a *SessionAttachments) Head(ctx context.Context, handle string) (*AttachmentMeta, error) {
	return a.registry.head(ctx, handle)
}

func (a *SessionAttachments) Release(ctx context.Context, handle string) error {
	return a.registry.release(ctx, handle, false)
}

type CallAttachments struct {
	registry *attachmentRegistry
}

func (a *CallAttachments) Put(ctx context.Context, input AttachmentPutInput) (AttachmentMeta, error) {
	return a.registry.putWithRetention(ctx, input, true)
}

func (a *CallAttachments) Get(ctx context.Context, handle string) (*Attachment, error) {
	return a.registry.get(ctx, handle)
}

func (a *CallAttachments) Head(ctx context.Context, handle string) (*AttachmentMeta, error) {
	return a.registry.head(ctx, handle)
}

func (a *CallAttachments) Keep(ctx context.Context, handle string) (bool, error) {
	return a.registry.keep(ctx, handle)
}

func (a *CallAttachments) Release(ctx context.Context, handle string) error {
	return a.registry.release(ctx, handle, true)
}

func IsAttachmentHandle(handle string) bool {
	n := utf8.RuneCountInString(handle)
	return n >= facts.AttachmentHandleMinLength && n <= facts.AttachmentHandleMaxLength
}

func IsAttachmentSchema(schema map[string]any) bool {
	if schema == nil {
		return false
	}
	t, _ := schema["type"].(string)
	f, _ := schema["format"].(string)
	return t == "string" && f == facts.AttachmentFormat
}

func IsSHA256Hex(value string) bool {
	if len(value) != 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		b := value[i]
		isHex := (b >= '0' && b <= '9') || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

func SanitizeAttachmentName(raw string) string {
	if raw == "" {
		return facts.AttachmentDefaultName
	}
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r <= 0x1f || r == 0x7f || r == '/' || r == '\\' || r == '"' || r == '\'' {
			b.WriteByte('_')
		} else {
			b.WriteRune(r)
		}
	}
	trimmed := strings.TrimSpace(b.String())
	if trimmed == "" || trimmed == "." || trimmed == ".." {
		return facts.AttachmentDefaultName
	}
	return trimmed
}

func NormalizeAttachmentMediaType(raw string) string {
	if raw == "" {
		return facts.AttachmentDefaultMediaType
	}
	base, _, _ := strings.Cut(raw, ";")
	base = strings.ToLower(strings.TrimSpace(base))
	if base == "" {
		return facts.AttachmentDefaultMediaType
	}
	return base
}

func ParseContentDispositionFilename(header string) string {
	if header == "" {
		return ""
	}
	parts := strings.Split(header, ";")
	for _, part := range parts[1:] {
		trimmed := strings.TrimSpace(part)
		lower := strings.ToLower(trimmed)
		if strings.HasPrefix(lower, "filename*=") {
			val := strings.Trim(strings.TrimSpace(trimmed[10:]), `"`)
			if _, rest, ok := strings.Cut(val, "''"); ok {
				val = rest
			}
			if decoded, ok := percentDecodeAttachment(val); ok && decoded != "" {
				return decoded
			}
		}
		if strings.HasPrefix(lower, "filename=") {
			val := strings.Trim(strings.TrimSpace(trimmed[9:]), `"`)
			if val != "" {
				return val
			}
		}
	}
	return ""
}

func AttachmentContentDisposition(name string) string {
	safe := SanitizeAttachmentName(name)
	return fmt.Sprintf(`attachment; filename="%s"`, safe)
}

func ParseAttachmentURI(uri string) (string, bool) {
	prefix := facts.MCPAttachmentScheme + "://"
	handle, ok := strings.CutPrefix(uri, prefix)
	if !ok || strings.Contains(handle, "/") || !IsAttachmentHandle(handle) {
		return "", false
	}
	return handle, true
}

func IsTextAttachmentMediaType(mediaType string) bool {
	base := NormalizeAttachmentMediaType(mediaType)
	return strings.HasPrefix(base, "text/") || base == "application/json" || strings.HasSuffix(base, "+json")
}

func MediaTypeForExtension(name string) string {
	idx := strings.LastIndexByte(name, '.')
	if idx < 0 || idx+1 >= len(name) {
		return facts.AttachmentDefaultMediaType
	}
	switch strings.ToLower(name[idx+1:]) {
	case "txt", "log":
		return "text/plain"
	case "md":
		return "text/markdown"
	case "json":
		return "application/json"
	case "csv":
		return "text/csv"
	case "xml":
		return "application/xml"
	case "html", "htm":
		return "text/html"
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	case "svg":
		return "image/svg+xml"
	case "pdf":
		return "application/pdf"
	case "fits", "fit", "fts":
		return "application/fits"
	case "gz":
		return "application/gzip"
	case "zip":
		return "application/zip"
	default:
		return facts.AttachmentDefaultMediaType
	}
}

func percentDecodeAttachment(s string) (string, bool) {
	var out []byte
	for i := 0; i < len(s); i++ {
		if s[i] == '%' {
			if i+2 >= len(s) {
				return "", false
			}
			b, err := hex.DecodeString(s[i+1 : i+3])
			if err != nil || len(b) != 1 {
				return "", false
			}
			out = append(out, b[0])
			i += 2
		} else {
			out = append(out, s[i])
		}
	}
	if !utf8.Valid(out) {
		return "", false
	}
	return string(out), true
}
