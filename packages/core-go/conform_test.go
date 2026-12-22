package acidcat_test

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
)

const (
	conformPollBuffer        = "5"
	conformPollLeaseMs       = "1000"
	conformWebhookMinTTLMs   = "1000"
	conformWebhookMaxSubs    = "3"
	conformAllowedOrigin     = "https://allowed.acid-cat.invalid"
	conformInterruptDeadline = 10 * time.Second
)

var fixtureBinaryPath string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "acid-cat-core-go-fixture-")
	if err != nil {
		fmt.Fprintf(os.Stderr, "temp dir: %v\n", err)
		os.Exit(1)
	}
	bin := filepath.Join(dir, "fixture")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	cmd := exec.Command("go", "build", "-o", bin, "./cmd/fixture")
	out, err := cmd.CombinedOutput()
	if err != nil {
		_ = os.RemoveAll(dir)
		fmt.Fprintf(os.Stderr, "go build ./cmd/fixture failed: %v\n%s\n", err, out)
		os.Exit(1)
	}
	fixtureBinaryPath = bin
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot resolve test path")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", ".."))
}

type fixtureServer struct {
	cmd *exec.Cmd
	url string
}

func startFixtureServer(t *testing.T, extraArgs ...string) *fixtureServer {
	t.Helper()
	args := append([]string{"serve"}, extraArgs...)
	cmd := exec.Command(fixtureBinaryPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatalf("stdout pipe: %v", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatalf("start fixture server: %v", err)
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	lineCh := make(chan string, 1)
	errCh := make(chan error, 1)
	go func() {
		reader := bufio.NewReader(stdout)
		line, rErr := reader.ReadString('\n')
		if rErr != nil {
			errCh <- rErr
			return
		}
		lineCh <- strings.TrimSpace(line)
	}()
	select {
	case url := <-lineCh:
		return &fixtureServer{cmd: cmd, url: url}
	case rErr := <-errCh:
		t.Fatalf("fixture server exited before printing URL: %v\nstderr: %s", rErr, stderr.String())
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for fixture server URL\nstderr: %s", stderr.String())
	}
	return nil
}

func assertRunner(t *testing.T, prefix []string, label string, args []string, minimum int) map[string]any {
	t.Helper()
	cmdArgs := append(append(append([]string{}, prefix...), "--output", "json"), args...)
	cmd := exec.Command("pnpm", cmdArgs...)
	cmd.Dir = repoRoot(t)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()

	var report map[string]any
	if err := json.Unmarshal(stdout.Bytes(), &report); err != nil {
		t.Fatalf("%s wrote no JSON report (%v):\nstdout:\n%s\nstderr:\n%s", label, err, stdout.String(), stderr.String())
	}
	checks, _ := report["checks"].([]any)
	var problems []any
	for _, raw := range checks {
		c, _ := raw.(map[string]any)
		passed, _ := c["passed"].(bool)
		warning, _ := c["warning"].(bool)
		if !passed || warning {
			problems = append(problems, c)
		}
	}
	if len(problems) > 0 {
		pretty, _ := json.MarshalIndent(problems, "", "  ")
		t.Fatalf("%s reported %d problems:\n%s", label, len(problems), pretty)
	}
	if runErr != nil {
		t.Fatalf("%s failed (%v):\nstdout:\n%s\nstderr:\n%s", label, runErr, stdout.String(), stderr.String())
	}
	passedCount := int(report["passed"].(float64))
	if passedCount < minimum {
		t.Fatalf("%d checks passed, expected at least %d", passedCount, minimum)
	}
	return report
}

func assertConforms(t *testing.T, args []string, minimum int) map[string]any {
	t.Helper()
	return assertRunner(t, []string{"exec", "acid-cat", "conform"}, "conform", args, minimum)
}

func assertCoreSuite(t *testing.T, args []string, minimum int) map[string]any {
	t.Helper()
	return assertRunner(t, []string{"exec", "core-suite"}, "core-suite", args, minimum)
}

func generateTestCert(t *testing.T) (certPath, keyPath string) {
	t.Helper()
	dir := t.TempDir()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	keyDER, err := x509.MarshalECPrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	certPath = filepath.Join(dir, "cert.pem")
	keyPath = filepath.Join(dir, "key.pem")
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	if err := os.WriteFile(certPath, certPEM, 0o600); err != nil {
		t.Fatalf("write cert: %v", err)
	}
	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		t.Fatalf("write key: %v", err)
	}
	return certPath, keyPath
}

func TestConformMCPOverHTTPWithHandshakePollAndWebhooks(t *testing.T) {
	cert, key := generateTestCert(t)
	server := startFixtureServer(t, "--webhook-ca", cert, "--allowed-origin", conformAllowedOrigin)
	args := []string{
		"--mcp", server.url + "/mcp",
		"--mcp-handshake",
		"--allowed-origin", conformAllowedOrigin,
		"--mcp-text-only", server.url + "/mcp-text-only",
		"--mcp-oauth", server.url + "/oauth-mcp",
		"--poll-buffer", conformPollBuffer,
		"--poll-lease-mcp", server.url + "/mcp-lease",
		"--poll-lease-ms", conformPollLeaseMs,
		"--webhook-principal", "conform",
		"--webhook-other-principal", "conform-other",
		"--webhook-cert", cert,
		"--webhook-key", key,
		"--webhook-min-ttl-ms", conformWebhookMinTTLMs,
		"--webhook-max-subscriptions", conformWebhookMaxSubs,
	}
	report := assertConforms(t, args, 60)
	checks, _ := report["checks"].([]any)
	foundCard := false
	for _, raw := range checks {
		if c, ok := raw.(map[string]any); ok && c["rule"] == "spec/surfaces/mcp.md#server-card" {
			foundCard = true
			break
		}
	}
	if !foundCard {
		t.Fatal("default Server Card was not checked")
	}
}

func TestConformMCPOverStdio(t *testing.T) {
	command := fixtureBinaryPath + " mcp-stdio"
	textOnly := fixtureBinaryPath + " mcp-stdio --text-only"
	assertConforms(t, []string{
		"--mcp-stdio", command,
		"--mcp-stdio-text-only", textOnly,
		"--poll-buffer", conformPollBuffer,
	}, 50)
}

func TestConformHTTP(t *testing.T) {
	server := startFixtureServer(t, "--allowed-origin", conformAllowedOrigin)
	assertConforms(t, []string{"--cors-credentials", server.url, "--allowed-origin", conformAllowedOrigin}, 2)
	assertConforms(t, []string{"--http", server.url + "/api", "--allowed-origin", conformAllowedOrigin}, 20)
	assertCoreSuite(t, []string{
		"--context-http", server.url + "/context-api",
		"--context-mcp", server.url + "/context-mcp",
		"--context-token", "conform-token",
		"--context-caller", "conform-caller",
	}, 5)
}

func TestConformCapnp(t *testing.T) {
	cases := []struct {
		name       string
		serverArgs []string
		extraFlags []string
		minimum    int
	}{
		{
			name:       "plain",
			serverArgs: []string{"serve-capnp", "--buffer-limit", "4"},
			minimum:    19,
		},
		{
			name:       "zstd",
			serverArgs: []string{"serve-capnp", "--buffer-limit", "4", "--zstd"},
			extraFlags: []string{"--capnp-compression", "zstd"},
			minimum:    21,
		},
		{
			name:       "zstd-stream",
			serverArgs: []string{"serve-capnp", "--buffer-limit", "4", "--zstd-stream"},
			extraFlags: []string{"--capnp-compression", "zstd-stream"},
			minimum:    21,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cmd := exec.Command(fixtureBinaryPath, tc.serverArgs...)
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatalf("stdout pipe: %v", err)
			}
			cmd.Stderr = os.Stderr
			if err := cmd.Start(); err != nil {
				t.Fatalf("start fixture serve-capnp: %v", err)
			}
			t.Cleanup(func() {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
			})
			line, err := bufio.NewReader(stdout).ReadString('\n')
			if err != nil {
				t.Fatalf("read capnp address: %v", err)
			}
			addr := strings.TrimSpace(line)
			args := append([]string{"--capnp", addr, "--capnp-mode", "gate", "--capnp-token", "conform-token", "--capnp-buffer-limit", "4"}, tc.extraFlags...)
			report := assertConforms(t, args, tc.minimum)
			checks, _ := report["checks"].([]any)
			hasLifecycle := false
			for _, raw := range checks {
				if c, ok := raw.(map[string]any); ok && c["rule"] == "spec/invocation.md#sessions" {
					hasLifecycle = true
					break
				}
			}
			if !hasLifecycle {
				t.Fatalf("Cap'n Proto lifecycle traces were not checked")
			}
		})
	}
}

func TestConformCLI(t *testing.T) {
	command := fixtureBinaryPath + " cli"
	blocking := fixtureBinaryPath + " cli-blocking"
	assertConforms(t, []string{"--cli", command}, 20)
	assertCoreSuite(t, []string{"--cli-blocking", blocking}, 2)
}

func TestConformCLITargets(t *testing.T) {
	assertConforms(t, []string{"--cli-targets", fixtureBinaryPath + " cli-target"}, 4)
}

func TestConformCLIForwarded(t *testing.T) {
	server := startFixtureServer(t)
	command := fmt.Sprintf("%s cli-forwarded %s/cli", fixtureBinaryPath, server.url)
	forwarded := fixtureBinaryPath + " cli-forwarded"
	assertConforms(t, []string{"--cli", command}, 20)
	assertCoreSuite(t, []string{"--forwarded-cli", forwarded}, 5)
}

func TestConformLanguage(t *testing.T) {
	command := fixtureBinaryPath + " language"
	assertCoreSuite(t, []string{"--language", command}, 9)
}

func TestConformServerStop(t *testing.T) {
	command := fixtureBinaryPath + " serve-stop"
	assertConforms(t, []string{"--stop-server", command}, 3)
}

func waitForFile(t *testing.T, path string, what string) {
	t.Helper()
	deadline := time.Now().Add(conformInterruptDeadline)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out: %s (%s)", what, path)
}

type exitedProcess struct {
	code           int
	hasCode        bool
	signal         syscall.Signal
	stdout         string
	stderr         string
	afterInterrupt time.Duration
}

func runInterruptedAfterMarker(t *testing.T, cmd *exec.Cmd, marker string, interrupt func(*exec.Cmd) time.Time) exitedProcess {
	t.Helper()
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatalf("start process: %v", err)
	}
	waitForFile(t, marker, "process did not write marker")
	interruptedAt := interrupt(cmd)

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	var waitErr error
	select {
	case waitErr = <-done:
	case <-time.After(conformInterruptDeadline):
		_ = cmd.Process.Kill()
		<-done
		t.Fatalf("process did not exit after interrupt")
	}
	elapsed := time.Since(interruptedAt)

	res := exitedProcess{
		stdout:         stdout.String(),
		stderr:         stderr.String(),
		afterInterrupt: elapsed,
	}
	if waitErr == nil {
		res.hasCode = true
		res.code = 0
		return res
	}
	var exitErr *exec.ExitError
	if errors.As(waitErr, &exitErr) {
		if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok {
			if ws.Signaled() {
				res.signal = ws.Signal()
				return res
			}
			res.hasCode = true
			res.code = ws.ExitStatus()
			return res
		}
		res.hasCode = true
		res.code = exitErr.ExitCode()
	}
	return res
}

func TestCLIFinishAfterCancel(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("SIGINT tests require Unix")
	}
	t.Run("finishes cleanly and exits with value code", func(t *testing.T) {
		dir := t.TempDir()
		marker := filepath.Join(dir, "serving")
		cmd := exec.Command(fixtureBinaryPath, "cli-finishing", "fixture", "serve", "--marker", marker)
		cmd.Env = append(os.Environ(), "FIXTURE_INTERRUPT_GRACE_MS=60000")
		exited := runInterruptedAfterMarker(t, cmd, marker, func(c *exec.Cmd) time.Time {
			now := time.Now()
			_ = c.Process.Signal(syscall.SIGINT)
			return now
		})
		if !exited.hasCode || exited.code != cli.ExitValue {
			t.Fatalf("got exit (%v, %d, sig %v), want %d", exited.hasCode, exited.code, exited.signal, cli.ExitValue)
		}
		if exited.stdout != "{\"closed\":true}\n" || exited.stderr != "" {
			t.Fatalf("unexpected output stdout=%q stderr=%q", exited.stdout, exited.stderr)
		}
		if _, err := os.Stat(marker + ".closed"); err != nil {
			t.Fatalf("expected .closed marker file: %v", err)
		}
	})

	t.Run("exits 130 after grace period when stuck", func(t *testing.T) {
		dir := t.TempDir()
		marker := filepath.Join(dir, "serving")
		grace := 200 * time.Millisecond
		cmd := exec.Command(fixtureBinaryPath, "cli-finishing", "fixture", "serve", "--marker", marker, "--stuck")
		cmd.Env = append(os.Environ(), fmt.Sprintf("FIXTURE_INTERRUPT_GRACE_MS=%d", grace.Milliseconds()))
		exited := runInterruptedAfterMarker(t, cmd, marker, func(c *exec.Cmd) time.Time {
			now := time.Now()
			_ = c.Process.Signal(syscall.SIGINT)
			return now
		})
		if !exited.hasCode || exited.code != cli.ExitCancelled {
			t.Fatalf("got exit (%v, %d, sig %v), want %d", exited.hasCode, exited.code, exited.signal, cli.ExitCancelled)
		}
		if exited.stdout != "" || exited.stderr != "" {
			t.Fatalf("unexpected output stdout=%q stderr=%q", exited.stdout, exited.stderr)
		}
		if exited.afterInterrupt < grace {
			t.Fatalf("exited %v after interrupt, before grace %v", exited.afterInterrupt, grace)
		}
	})
}

func TestCLIHostSignalRestoration(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("SIGINT tests require Unix")
	}
	runHost := func(t *testing.T, mode string) (int, bool, syscall.Signal, string) {
		t.Helper()
		cmd := exec.Command(fixtureBinaryPath, mode, "fixture", "echo", "--text", "hi")
		stdin, err := cmd.StdinPipe()
		if err != nil {
			t.Fatalf("stdin pipe: %v", err)
		}
		stderr, err := cmd.StderrPipe()
		if err != nil {
			t.Fatalf("stderr pipe: %v", err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatalf("start %s: %v", mode, err)
		}
		lines := make(chan string, 16)
		go func() {
			sc := bufio.NewScanner(stderr)
			for sc.Scan() {
				lines <- sc.Text()
			}
			close(lines)
		}()
		var written strings.Builder
		waitLine := func(expected string) bool {
			timer := time.NewTimer(conformInterruptDeadline)
			defer timer.Stop()
			for {
				select {
				case line, ok := <-lines:
					if !ok {
						return false
					}
					written.WriteString(line + "\n")
					if line == expected {
						return true
					}
				case <-timer.C:
					return false
				}
			}
		}
		ended := false
		var waitErr error
		waited := false
		if waitLine("returned") {
			_ = cmd.Process.Signal(syscall.SIGINT)
			if mode == "cli-then-host-with-no-handler" {
				done := make(chan error, 1)
				go func() { done <- cmd.Wait() }()
				select {
				case waitErr = <-done:
					waited = true
					ended = true
				case <-time.After(conformInterruptDeadline):
					_ = stdin.Close()
					_ = cmd.Process.Kill()
					waitErr = <-done
					waited = true
				}
			} else if waitLine("interrupt 1") {
				_ = cmd.Process.Signal(syscall.SIGINT)
				if waitLine("interrupt 2") {
					_ = stdin.Close()
					ended = waitLine("still running")
				}
			}
		}
		if !ended {
			_ = cmd.Process.Kill()
		}
		if !waited {
			waitErr = cmd.Wait()
		}
		for line := range lines {
			written.WriteString(line + "\n")
		}
		if waitErr == nil {
			return 0, true, 0, written.String()
		}
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok {
				if ws.Signaled() {
					return 0, false, ws.Signal(), written.String()
				}
				return ws.ExitStatus(), true, 0, written.String()
			}
		}
		return -1, false, 0, written.String()
	}

	const hostStillRunning = "returned\ninterrupt 1\ninterrupt 2\nstill running\n"

	t.Run("cli-then-host", func(t *testing.T) {
		code, hasCode, sig, stderr := runHost(t, "cli-then-host")
		if !hasCode || code != 0 || sig != 0 || stderr != hostStillRunning {
			t.Fatalf("got code=(%v,%d) sig=%v stderr=%q", hasCode, code, sig, stderr)
		}
	})

	t.Run("host-then-cli", func(t *testing.T) {
		code, hasCode, sig, stderr := runHost(t, "host-then-cli")
		if !hasCode || code != 0 || sig != 0 || stderr != hostStillRunning {
			t.Fatalf("got code=(%v,%d) sig=%v stderr=%q", hasCode, code, sig, stderr)
		}
	})

	t.Run("cli-then-host-with-no-handler", func(t *testing.T) {
		code, hasCode, sig, stderr := runHost(t, "cli-then-host-with-no-handler")
		if hasCode || sig != syscall.SIGINT || stderr != "returned\n" {
			t.Fatalf("got code=(%v,%d) sig=%v stderr=%q, want SIGINT and 'returned\\n'", hasCode, code, sig, stderr)
		}
	})
}

func catalogShape(catalog map[string]any) map[string]any {
	mark := func(raw any, schemas []string) map[string]any {
		items, _ := raw.(map[string]any)
		out := make(map[string]any, len(items))
		for id, rawItem := range items {
			item, _ := rawItem.(map[string]any)
			members := make(map[string]any, len(item))
			for k, v := range item {
				isSchema := false
				for _, s := range schemas {
					if k == s {
						isSchema = true
						break
					}
				}
				if isSchema {
					members[k] = true
				} else if k == "failures" {
					tags, _ := v.(map[string]any)
					marked := make(map[string]any, len(tags))
					for tag := range tags {
						marked[tag] = true
					}
					members[k] = marked
				} else {
					members[k] = v
				}
			}
			out[id] = members
		}
		return out
	}
	return map[string]any{
		"acidcat":      catalog["acidcat"],
		"description":  catalog["description"],
		"targets":      catalog["targets"],
		"capabilities": mark(catalog["capabilities"], []string{"input", "output", "state"}),
		"events":       mark(catalog["events"], []string{"input", "payload"}),
	}
}

func TestConformCatalogShapeAndCheckStrict(t *testing.T) {
	out, err := exec.Command(fixtureBinaryPath, "catalog").Output()
	if err != nil {
		t.Fatalf("fixture catalog: %v", err)
	}
	file := filepath.Join(t.TempDir(), "fixture.acidcat.json")
	if err := os.WriteFile(file, out, 0o600); err != nil {
		t.Fatalf("write catalog: %v", err)
	}
	check := exec.Command("pnpm", "exec", "acid-cat", "check", "--strict", "--output", "json", file)
	check.Dir = repoRoot(t)
	checkOut, checkErr := check.CombinedOutput()
	var report map[string]any
	if err := json.Unmarshal(checkOut, &report); err != nil {
		t.Fatalf("acid-cat check output (%v):\n%s", err, checkOut)
	}
	if checkErr != nil || report["conforms"] != true {
		t.Fatalf("acid-cat check --strict failed (%v):\n%s", checkErr, checkOut)
	}

	var generated map[string]any
	if err := json.Unmarshal(out, &generated); err != nil {
		t.Fatalf("unmarshal generated catalog: %v", err)
	}
	conformBytes, err := os.ReadFile(filepath.Join(repoRoot(t), "packages", "cli", "conformance", "acidcatgen", "fixture.acidcat.json"))
	if err != nil {
		t.Fatalf("read fixture.acidcat.json: %v", err)
	}
	var conformCatalog map[string]any
	if err := json.Unmarshal(conformBytes, &conformCatalog); err != nil {
		t.Fatalf("unmarshal fixture.acidcat.json: %v", err)
	}

	gotShape := catalogShape(generated)
	wantShape := catalogShape(conformCatalog)
	if !acidcat.JSONEqual(gotShape, wantShape) {
		gotB, _ := json.MarshalIndent(gotShape, "", "  ")
		wantB, _ := json.MarshalIndent(wantShape, "", "  ")
		t.Fatalf("catalog shape mismatch:\nGOT:\n%s\nWANT:\n%s", gotB, wantB)
	}

	caps := generated["capabilities"].(map[string]any)
	note := caps["fixture.note"].(map[string]any)
	noteInput := note["input"].(map[string]any)
	if noteInput["$ref"] != "#/$defs/Note" || noteInput["description"] != "The note." {
		t.Fatalf("unexpected fixture.note input schema: %#v", noteInput)
	}
}
