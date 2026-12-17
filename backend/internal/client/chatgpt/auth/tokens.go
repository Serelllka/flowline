package auth

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

type tokenResponse struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
	IDToken string `json:"id_token"`
	Type    string `json:"token_type"`
	Scope   string `json:"scope"`
	Expires int64  `json:"expires_in"`
}

var errProvider = errors.New("не удалось получить ответ от сервера входа OpenAI")
var errGrant = errors.New("срок авторизации ChatGPT истёк. Войдите заново")

func granted(scope string) bool { return slices.Contains(strings.Fields(scope), permission) }

func (m *Manager) post(ctx context.Context, endpoint string, form url.Values) ([]byte, error) {
	form.Set("client_id", m.reg.Client)
	req, err := http.NewRequestWithContext(ctx, "POST", issuer+"/api/accounts/oauth/"+endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, errProvider
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := m.http.Do(req)
	if err != nil {
		return nil, errProvider
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, errProvider
	}
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		json.Unmarshal(data, &e)
		switch e.Error {
		case "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused":
			return nil, errGrant
		case "invalid_client":
			return nil, errors.New("OpenAI отклонил регистрацию Flowline")
		}
		return nil, errProvider
	}

	return data, nil
}

func (m *Manager) requestTokens(ctx context.Context, form url.Values) (*tokenResponse, error) {
	form.Set("resource", resource)
	data, err := m.post(ctx, "token", form)
	if err != nil {
		return nil, err
	}
	var t tokenResponse
	if json.Unmarshal(data, &t) != nil || !strings.EqualFold(t.Type, "Bearer") || t.Access == "" || strings.ContainsAny(t.Access, "\r\n\x00") || t.Expires <= 0 || t.Expires > 86400 {
		return nil, errProvider
	}

	return &t, nil
}

func (m *Manager) storeSession(t *tokenResponse, email string) error {
	s := &session{Access: t.Access, Refresh: t.Refresh, Email: email, Scope: t.Scope, Expires: time.Now().Add(time.Duration(t.Expires) * time.Second)}
	raw, err := json.Marshal(s)
	if err != nil {
		return errStorage
	}
	if err := m.vault.save(m.account(), raw); err != nil {
		return err
	}

	m.session = s
	if !granted(s.Scope) {
		return errPlan
	}
	return nil
}

func (m *Manager) Token(ctx context.Context) (string, error) { return m.Refresh(ctx, "") }

// AgentToken accounts for a process that cannot replace its credential mid-turn.
func (m *Manager) AgentToken(ctx context.Context) (string, error) {
	var lifetime time.Duration
	if deadline, ok := ctx.Deadline(); ok {
		lifetime = time.Until(deadline)
	}
	return m.access(ctx, "", lifetime)
}

func (m *Manager) Refresh(ctx context.Context, staleToken string) (string, error) {
	return m.access(ctx, staleToken, 0)
}

func (m *Manager) access(ctx context.Context, staleToken string, lifetime time.Duration) (string, error) {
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
	s := m.session
	if s == nil {
		return "", errLogin
	}
	if !granted(s.Scope) {
		return "", errPlan
	}
	if s.Access != staleToken && time.Until(s.Expires) > max(2*time.Minute, lifetime) {
		return s.Access, nil
	}

	if s.Refresh == "" {
		return "", m.invalidate()
	}
	t, err := m.requestTokens(ctx, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.Refresh}})
	if errors.Is(err, errGrant) {
		return "", m.invalidate()
	}
	if err != nil {
		return "", err
	}

	if t.Scope == "" {
		t.Scope = s.Scope
	}
	if t.Refresh == "" {
		return "", m.invalidate()
	}
	err = m.storeSession(t, s.Email)
	if err != nil && !errors.Is(err, errPlan) {
		m.invalidate()
	}
	m.publish(err)
	if err != nil {
		return "", err
	}

	return t.Access, nil
}

func (m *Manager) invalidate() error {
	m.session = nil
	err := errGrant
	if removeErr := m.vault.remove(m.account()); removeErr != nil {
		err = removeErr
	}
	m.publish(err)
	return err
}

func (m *Manager) Disconnect(ctx context.Context) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.initErr != nil {
		return m.initErr
	}
	if m.pending != nil {
		m.stop()
		m.publish(nil)
		return nil
	}

	var warning error
	if s := m.session; s != nil {
		if s.Refresh != "" && !m.revoke(ctx, s.Refresh) {
			warning = errors.New("Flowline отключён локально. OpenAI не подтвердил отзыв доступа. Отключите Flowline в настройках ChatGPT")
		}
		if err := m.vault.remove(m.account()); err != nil {
			m.publish(err)
			return err
		}
		m.session = nil
	}
	m.publish(warning)

	return nil
}

func (m *Manager) revoke(ctx context.Context, refresh string) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	form := url.Values{"token": {refresh}, "token_type_hint": {"refresh_token"}}
	for attempt := 0; attempt < 2; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return false
			case <-time.After(300 * time.Millisecond):
			}
		}
		_, err := m.post(ctx, "revoke", form)
		if err == nil || errors.Is(err, errGrant) {
			return true
		}
		if !errors.Is(err, errProvider) {
			break
		}
	}
	return false
}
