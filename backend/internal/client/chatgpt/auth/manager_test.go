package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type memoryVault map[string][]byte

func (v memoryVault) load(k string) ([]byte, error) { return v[k], nil }
func (v memoryVault) save(k string, b []byte) error { v[k] = b; return nil }
func (v memoryVault) remove(k string) error         { delete(v, k); return nil }

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(code int, data any) (*http.Response, error) {
	b, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
}

func sign(key *rsa.PrivateKey, claims map[string]any) string {
	encode := base64.RawURLEncoding.EncodeToString
	payload, _ := json.Marshal(claims)
	raw := encode([]byte(`{"alg":"RS256","kid":"test"}`)) + "." + encode(payload)
	digest := sha256.Sum256([]byte(raw))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		panic(err)
	}
	return raw + "." + encode(signature)
}

func jwks(key *rsa.PrivateKey) (*http.Response, error) {
	return response(200, map[string]any{"keys": []map[string]string{{"kid": "test", "kty": "RSA", "n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": "AQAB"}}})
}

func authorize(t *testing.T, m *Manager) url.Values {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	raw, err := m.Start(ctx)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "auth.openai.com" || u.Path != "/api/accounts/authorize" {
		t.Fatal("unexpected auth endpoint")
	}
	return u.Query()
}

func callback(t *testing.T, auth url.Values, state, host string) int {
	t.Helper()
	q := url.Values{"state": {state}, "code": {"code"}, "client_id": {"issued"}}
	req, err := http.NewRequestWithContext(t.Context(), "GET", auth.Get("redirect_uri")+"?"+q.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if host != "" {
		req.Host = host
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	return resp.StatusCode
}

func TestLoginRefreshRestoreAndRevoke(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	v := memoryVault{}
	var refreshes, revokes atomic.Int32
	var params atomic.Value
	client := &http.Client{Transport: transport(func(r *http.Request) (*http.Response, error) {
		p := params.Load().(url.Values)
		if r.URL.Host != "auth.openai.com" {
			return nil, errors.New("unexpected origin")
		}
		if r.URL.Path == "/.well-known/jwks.json" {
			return jwks(key)
		}
		if r.Method != "POST" || r.FormValue("client_id") != "issued" {
			t.Error("wrong client ID")
		}
		if r.URL.Path == "/api/accounts/oauth/revoke" {
			revokes.Add(1)
			if r.FormValue("token") != "rotated" || r.FormValue("token_type_hint") != "refresh_token" {
				t.Error("wrong revocation")
			}
			return response(200, nil)
		}
		if r.URL.Path != "/api/accounts/oauth/token" || r.FormValue("resource") != resource {
			t.Error("wrong token endpoint")
		}
		if r.FormValue("grant_type") == "refresh_token" {
			refreshes.Add(1)
			if r.FormValue("refresh_token") != "first-refresh" || r.Form.Has("scope") {
				t.Error("invalid refresh")
			}
			return response(200, map[string]any{"token_type": "Bearer", "access_token": "new-access", "refresh_token": "rotated", "expires_in": 3600})
		}
		verifier := sha256.Sum256([]byte(r.FormValue("code_verifier")))
		if base64.RawURLEncoding.EncodeToString(verifier[:]) != p.Get("code_challenge") || r.FormValue("redirect_uri") != p.Get("redirect_uri") || r.FormValue("code") != "code" {
			t.Error("invalid PKCE or code exchange")
		}
		id := sign(key, map[string]any{"iss": issuer, "aud": "issued", "sub": "account", "nonce": p.Get("nonce"), "exp": time.Now().Unix() + 3600, "email": "test@example.com"})
		scope := "openid email"
		if p.Get("prompt") == "consent" {
			scope += " " + permission
		}
		return response(200, map[string]any{"token_type": "Bearer", "access_token": "first-access", "refresh_token": "first-refresh", "expires_in": 3600, "scope": scope, "id_token": id})
	})}
	m := newManager(dir, v, client)
	defer m.Close()
	p := authorize(t, m)
	params.Store(p)
	if !m.Status().Pending || p.Get("client_id") != dynamic || p.Get("agent_name_hint") != "Flowline" || p.Get("nonce") == "" || p.Get("state") == "" || p.Get("code_challenge_method") != "S256" || !granted(p.Get("scope")) || !strings.HasPrefix(p.Get("ext_agent_host_id"), "urn:uuid:") {
		t.Fatal("bad registration")
	}
	if _, err := m.Start(t.Context()); err == nil {
		t.Fatal("pending start accepted")
	}
	if callback(t, p, "wrong", "") != 400 || callback(t, p, p.Get("state"), "attacker.example") != 400 || !m.Status().Pending {
		t.Fatal("invalid callback consumed pending state")
	}
	if callback(t, p, p.Get("state"), "") != 400 || !m.Status().SignedIn || m.Status().Connected || m.Status().Pending {
		t.Fatal("missing permission accepted")
	}
	if _, err := m.Token(t.Context()); !errors.Is(err, errPlan) {
		t.Fatal(err)
	}

	p2 := authorize(t, m)
	params.Store(p2)
	if p2.Get("client_id") != "issued" || p2.Get("ext_agent_host_id") != p.Get("ext_agent_host_id") || p2.Has("agent_name_hint") || p2.Get("state") == p.Get("state") || p2.Get("prompt") != "consent" {
		t.Fatal("invalid reauthorization")
	}
	if callback(t, p2, p2.Get("state"), "") != 200 || !m.Status().Connected || m.Status().Email != "test@example.com" {
		t.Fatal(m.Status())
	}
	raw, err := os.ReadFile(m.path)
	if err != nil || strings.Contains(string(raw), "first-") || strings.Contains(string(raw), "test@example.com") {
		t.Fatal("unexpected registration data")
	}
	m.Close()

	restored := newManager(dir, v, client)
	defer restored.Close()
	if !restored.Status().Connected {
		t.Fatal("lost session")
	}
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			token, err := restored.Refresh(t.Context(), "first-access")
			if err != nil || token != "new-access" {
				t.Error("bad token rotation")
			}
		})
	}
	wg.Wait()
	if refreshes.Load() != 1 {
		t.Fatal("concurrent rotation")
	}
	if err := restored.Disconnect(t.Context()); err != nil || len(v) != 0 || revokes.Load() != 1 || restored.Status().Connected {
		t.Fatal("session not revoked")
	}
	if _, err := restored.Token(t.Context()); err == nil {
		t.Fatal("still connected")
	}
	if next := authorize(t, restored); next.Get("client_id") != "issued" || next.Has("prompt") {
		t.Fatal("registration lost on sign-out")
	}
}

func TestAgentRefreshesBeforeLongTurn(t *testing.T) {
	var calls int
	m := newManager(t.TempDir(), memoryVault{}, &http.Client{Transport: transport(func(r *http.Request) (*http.Response, error) {
		calls++
		return response(200, map[string]any{"token_type": "Bearer", "access_token": "fresh", "refresh_token": "rotated", "expires_in": 3600})
	})})
	defer m.Close()
	if err := m.storeSession(&tokenResponse{Access: "short", Refresh: "renew", Scope: permission, Expires: 600}, ""); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Minute)
	defer cancel()
	if token, err := m.Token(ctx); err != nil || token != "short" {
		t.Fatal("ordinary request refreshed too early")
	}
	for range 2 {
		if token, err := m.AgentToken(ctx); err != nil || token != "fresh" || calls != 1 {
			t.Fatal("agent must start with a token covering its deadline")
		}
	}
}

func TestLocalDisconnectWhenRevocationUnavailable(t *testing.T) {
	v := memoryVault{}
	var calls int
	m := newManager(t.TempDir(), v, &http.Client{Transport: transport(func(r *http.Request) (*http.Response, error) {
		calls++
		return response(http.StatusServiceUnavailable, nil)
	})})
	defer m.Close()
	m.reg = registration{Host: "host", Client: "client", Subject: "subject"}
	if err := m.storeSession(&tokenResponse{Access: "access", Refresh: "renew", Scope: permission, Expires: 3600}, ""); err != nil {
		t.Fatal(err)
	}
	m.publish(nil)
	if err := m.Disconnect(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := m.Status(); calls != 2 || len(v) != 0 || status.SignedIn || status.Connected || !strings.Contains(status.Error, "локально") {
		t.Fatalf("unsafe local signout: %+v, %d attempts", status, calls)
	}
}

func TestInvalidIdentity(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	m := newManager(t.TempDir(), memoryVault{}, &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) { return jwks(key) })})
	defer m.Close()
	for field, value := range map[string]any{"iss": "other", "sub": "", "aud": "other", "exp": 0, "nonce": "other", "azp": "other", "signature": true} {
		t.Run(field, func(t *testing.T) {
			claims := map[string]any{"iss": issuer, "sub": "a", "aud": "issued", "exp": time.Now().Unix() + 3600, "nonce": "nonce"}
			claims[field] = value
			token := sign(key, claims)
			if field == "signature" {
				parts := strings.Split(token, ".")
				token = parts[0] + "." + parts[1] + ".AA"
			}
			if _, err := m.verify(t.Context(), token, "issued", "nonce"); !errors.Is(err, errIdentity) {
				t.Fatal("invalid identity accepted")
			}
		})
	}
}

func TestCancelReplayAndDenied(t *testing.T) {
	m := newManager(t.TempDir(), memoryVault{}, &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) { t.Error("unexpected request"); return nil, errProvider })})
	defer m.Close()
	authorize(t, m)
	a := m.pending
	if err := m.Disconnect(t.Context()); err != nil || m.Status().Pending {
		t.Fatal("cancel failed")
	}
	if err := m.complete(a, url.Values{}); err == nil {
		t.Fatal("cancelled attempt accepted")
	}

	authorize(t, m)
	a = m.pending
	if err := m.complete(a, url.Values{"error": {"access_denied"}, "error_description": {"PRIVATE"}}); err == nil || strings.Contains(fmt.Sprint(m.Status()), "PRIVATE") {
		t.Fatal("unsafe error")
	}
	if err := m.complete(a, url.Values{"code": {"x"}, "client_id": {"issued"}}); err == nil {
		t.Fatal("replay accepted")
	}

	if retry := authorize(t, m); retry.Get("prompt") != "consent" {
		t.Fatal("decline not followed by explicit consent on retry")
	}
}

func TestInvalidGrantClearsSession(t *testing.T) {
	v := memoryVault{}
	m := newManager(t.TempDir(), v, &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) {
		return response(400, map[string]string{"error": "invalid_grant"})
	})})
	defer m.Close()
	if err := m.storeSession(&tokenResponse{Access: "expired", Refresh: "old", Scope: permission}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Token(t.Context()); !errors.Is(err, errGrant) || len(v) != 0 || m.Status().Connected {
		t.Fatal("invalid grant remained active")
	}
}
