package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	issuer       = "https://auth.openai.com"
	resource     = "https://api.openai.com/v1"
	dynamic      = "dynamic_agent_client"
	permission   = "chatgpt.tokens.use.direct"
	callbackPath = "/auth/callback"
)

var (
	errUnsupported = errors.New("для входа в ChatGPT требуется macOS со Связкой ключей и сборка с cgo")
	errLogin       = errors.New("войдите в ChatGPT заново")
	errPlan        = errors.New("не разрешено использование подписки ChatGPT. Повторите вход и предоставьте доступ")
	errStorage     = errors.New("не удалось открыть хранилище подключения ChatGPT")
)

type Status struct {
	SignedIn  bool   `json:"signedIn"`
	Connected bool   `json:"connected"`
	Pending   bool   `json:"pending"`
	Email     string `json:"email"`
	Error     string `json:"error"`
}

type registration struct {
	Host    string `json:"host"`
	Client  string `json:"client,omitempty"`
	Subject string `json:"subject,omitempty"`
}

type session struct {
	Access, Refresh, Email, Scope string
	Expires                       time.Time
}

type vault interface {
	load(string) ([]byte, error)
	save(string, []byte) error
	remove(string) error
}

type Manager struct {
	mu       sync.Mutex
	status   atomic.Pointer[Status]
	path     string
	vault    vault
	http     *http.Client
	reg      registration
	session  *session
	pending  *attempt
	initErr  error
	closed   bool
	declined bool
}

type attempt struct {
	server                           *http.Server
	timer                            *time.Timer
	redirect, state, nonce, verifier string
	deadline                         time.Time
}

func New(dataDir string) *Manager {
	return newManager(dataDir, systemVault(), &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }})
}

func newManager(dir string, v vault, client *http.Client) *Manager {
	m := &Manager{vault: v, path: filepath.Join(dir, "chatgpt-registration.json"), http: client}
	m.initErr = m.restore()
	m.publish(m.initErr)

	return m
}

func (m *Manager) restore() error {
	data, err := os.ReadFile(m.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || json.Unmarshal(data, &m.reg) != nil || m.reg.Host == "" || (m.reg.Client == "" && m.reg.Subject != "") || m.reg.Client == dynamic || strings.ContainsAny(m.reg.Host+m.reg.Client, "\x00\r\n") {
		return errStorage
	}
	if m.reg.Client == "" || m.reg.Subject == "" {
		return nil
	}

	if m.vault == nil {
		return errUnsupported
	}
	raw, err := m.vault.load(m.account())
	if err != nil {
		return err
	}
	if len(raw) == 0 {
		return nil
	}

	var s session
	if json.Unmarshal(raw, &s) != nil || s.Access == "" {
		return errStorage
	}
	m.session = &s

	return nil
}

func (m *Manager) account() string {
	key := sha256.Sum256([]byte(m.reg.Host + "\x00" + m.reg.Client + "\x00" + m.reg.Subject))

	return base64.RawURLEncoding.EncodeToString(key[:])
}

func (m *Manager) saveRegistration(reg registration) error {
	if os.MkdirAll(filepath.Dir(m.path), 0700) != nil {
		return errStorage
	}
	data, err := json.Marshal(reg)
	if err != nil {
		return errStorage
	}
	f, err := os.CreateTemp(filepath.Dir(m.path), ".chatgpt-*")
	if err != nil {
		return errStorage
	}
	defer os.Remove(f.Name())

	_, err = f.Write(data)
	if closeErr := f.Close(); err != nil || closeErr != nil {
		return errStorage
	}
	if os.Rename(f.Name(), m.path) != nil {
		return errStorage
	}
	m.reg = reg

	return nil
}

func (m *Manager) Status() Status { return *m.status.Load() }

func (m *Manager) publish(err error) {
	s := &Status{Pending: m.pending != nil}
	if m.session != nil {
		s.SignedIn = true
		s.Email = m.session.Email
		s.Connected = granted(m.session.Scope)
		if !s.Connected && err == nil && !s.Pending {
			err = errPlan
		}
	}
	if err != nil {
		s.Error = err.Error()
	}
	m.status.Store(s)
}

func random() string { return base64.RawURLEncoding.EncodeToString(randBytes(32)) }

func randBytes(n int) []byte {
	b := make([]byte, n)
	rand.Read(b)

	return b
}

func hostID() string {
	b := randBytes(16)
	b[6] = (b[6] & 0xf) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80

	return fmt.Sprintf("urn:uuid:%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func (m *Manager) Start(ctx context.Context) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := ctx.Err(); err != nil {
		return "", err
	}
	if m.closed {
		return "", context.Canceled
	}
	if m.initErr != nil {
		return "", m.initErr
	}
	if m.vault == nil {
		return "", errUnsupported
	}
	if m.pending != nil {
		return "", errors.New("вход в ChatGPT уже начат")
	}
	if m.Status().Connected {
		return "", errors.New("ChatGPT уже подключён")
	}
	if m.reg.Host == "" {
		if err := m.saveRegistration(registration{Host: hostID()}); err != nil {
			return "", err
		}
	}

	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", errors.New("не удалось открыть локальный порт входа в ChatGPT")
	}

	host := ln.Addr().String()
	a := &attempt{
		redirect: "http://" + host + callbackPath,
		state:    random(),
		nonce:    random(),
		verifier: random(),
		deadline: time.Now().Add(5 * time.Minute),
	}
	challenge := sha256.Sum256([]byte(a.verifier))
	params := url.Values{
		"client_id": {m.reg.Client}, "ext_agent_host_id": {m.reg.Host}, "response_type": {"code"},
		"redirect_uri": {a.redirect}, "scope": {"openid profile email offline_access resource.invoke " + permission},
		"resource": {resource}, "state": {a.state}, "nonce": {a.nonce}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])},
	}
	if m.reg.Client == "" {
		params.Set("client_id", dynamic)
		params.Set("agent_name_hint", "Flowline")
	}

	if m.declined || (m.session != nil && !granted(m.session.Scope)) {
		params.Set("prompt", "consent")
	}
	a.server = &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       5 * time.Second,
		MaxHeaderBytes:    16384,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	a.server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil || r.Host != host || r.Method != "GET" || r.URL.Path != callbackPath ||
			len(q["state"]) != 1 || q.Get("state") != a.state {
			http.Error(w, "Некорректный запрос входа", http.StatusBadRequest)
			return
		}
		if err := m.complete(a, q); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, "ChatGPT подключён. Можно закрыть эту вкладку и вернуться в Flowline.")
	})
	m.pending = a
	m.publish(nil)
	a.timer = time.AfterFunc(time.Until(a.deadline), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.pending == a {
			m.stop()
			m.publish(errors.New("время входа в ChatGPT истекло. Повторите вход"))
		}
	})
	go func() {
		if err := a.server.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.pending == a {
				m.stop()
				m.publish(errors.New("ошибка локального сервера входа ChatGPT"))
			}
		}
	}()

	return issuer + "/api/accounts/authorize?" + params.Encode(), nil
}

func (m *Manager) stop() {
	if a := m.pending; a != nil {
		m.pending = nil
		a.timer.Stop()
		go a.server.Shutdown(context.Background())
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	m.stop()
	m.publish(m.initErr)
}

func (m *Manager) complete(a *attempt, q url.Values) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending != a || time.Now().After(a.deadline) {
		return errors.New("попытка входа завершена")
	}
	m.stop()

	err := m.exchange(a, q)
	m.publish(err)

	return err
}

func (m *Manager) exchange(a *attempt, q url.Values) error {
	if q.Has("error") {
		m.declined = q.Get("error") == "access_denied"
		return errors.New("вход в ChatGPT отклонён. Повторите авторизацию")
	}
	if len(q["code"]) != 1 || q.Get("code") == "" || len(q["client_id"]) > 1 || (q.Has("iss") && q.Get("iss") != issuer) {
		return errLogin
	}

	reg := m.reg
	if reg.Client == "" {
		client := q.Get("client_id")
		if client == "" || client == dynamic || len(client) > 512 || strings.ContainsAny(client, "\x00\r\n") {
			return errLogin
		}
		reg.Client = client
	} else if q.Has("client_id") && q.Get("client_id") != reg.Client {
		return errLogin
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if m.reg.Client == "" {
		if err := m.saveRegistration(reg); err != nil {
			return err
		}
	}
	t, err := m.requestTokens(ctx, url.Values{
		"grant_type":    {"authorization_code"},
		"redirect_uri":  {a.redirect},
		"code":          {q.Get("code")},
		"code_verifier": {a.verifier},
	})
	if err != nil {
		return err
	}
	identity, err := m.verify(ctx, t.IDToken, reg.Client, a.nonce)
	if err != nil {
		return err
	}
	if reg.Subject != "" && reg.Subject != identity.Sub {
		return errors.New("выбран другой аккаунт ChatGPT")
	}

	reg.Subject = identity.Sub
	if err := m.saveRegistration(reg); err != nil {
		return err
	}
	m.declined = false

	return m.storeSession(t, identity.Email)
}
