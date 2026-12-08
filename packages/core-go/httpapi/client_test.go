package httpapi

import (
	"context"
	"net/http"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type cancellingReader struct {
	cancel context.CancelFunc
	ctx    context.Context
}

func (r *cancellingReader) Read([]byte) (int, error) {
	r.cancel()
	return 0, r.ctx.Err()
}

func (*cancellingReader) Close() error { return nil }

func TestReadJSONResponseCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	resp := &http.Response{
		StatusCode: http.StatusOK,
		Body:       &cancellingReader{cancel: cancel, ctx: ctx},
	}
	_, _, cf := readJSONResponse(ctx, resp)
	if cf == nil || cf.Kind != acidcat.KindCancelled {
		t.Fatalf("expected cancelled call failure, got %+v", cf)
	}
}
