package cli

import (
	"context"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const InterruptGrace = time.Duration(facts.InterruptGraceMs) * time.Millisecond

func listenForInterrupt(cancel context.CancelFunc, grace time.Duration) func() {
	sigCh := make(chan os.Signal, 4)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGINT)

	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)

	go func() {
		defer wg.Done()
		select {
		case <-done:
			return
		case <-sigCh:
		}
		select {
		case <-done:
			return
		default:
		}
		cancel()

		timer := time.NewTimer(grace)
		defer timer.Stop()
		select {
		case <-done:
			return
		case <-sigCh:
			select {
			case <-done:
				return
			default:
				os.Exit(ExitCancelled)
			}
		case <-timer.C:
			select {
			case <-done:
				return
			default:
				os.Exit(ExitCancelled)
			}
		}
	}()

	var stopOnce sync.Once
	return func() {
		stopOnce.Do(func() {
			signal.Stop(sigCh)
			close(done)
			wg.Wait()
		})
	}
}
