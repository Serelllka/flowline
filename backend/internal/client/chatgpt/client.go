package chatgpt

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"time"

	"flowline/internal/cli/codexagent"
	"flowline/internal/client/chatgpt/auth"
	"flowline/internal/model"
)

type session interface {
	Status() auth.Status
	Start(context.Context) (string, error)
	Disconnect(context.Context) error
	Token(context.Context) (string, error)
	AgentToken(context.Context) (string, error)
	Refresh(context.Context, string) (string, error)
	Close()
}

type Client struct {
	account    session
	httpClient *http.Client
	runAgent   func(context.Context, string, string, string, string, string, func(string)) (string, error)
	mu         sync.Mutex
	active     map[context.Context]context.CancelCauseFunc
}

type Status struct {
	auth.Status
	AgentAvailable bool `json:"agentAvailable"`
}

type Model struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func New(dataDir string) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 90 * time.Second

	return &Client{
		account: auth.New(dataDir),
		httpClient: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		runAgent: codexagent.Run,
	}
}

func (c *Client) Status() Status {
	_, err := exec.LookPath("codex")

	return Status{Status: c.account.Status(), AgentAvailable: err == nil}
}

func (c *Client) Connect(ctx context.Context) (string, error) {
	return c.account.Start(ctx)
}

func (c *Client) Disconnect(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, cancel := range c.active {
		cancel(errDisconnected)
	}
	return c.account.Disconnect(ctx)
}

var errDisconnected = errors.New("аккаунт ChatGPT отключён")

// Disconnect must also stop agents that already hold a short-lived access token.
func (c *Client) track(parent context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancelCause(parent)
	c.mu.Lock()
	if c.active == nil {
		c.active = make(map[context.Context]context.CancelCauseFunc)
	}
	c.active[ctx] = cancel
	c.mu.Unlock()
	return ctx, func() {
		cancel(nil)
		c.mu.Lock()
		delete(c.active, ctx)
		c.mu.Unlock()
	}
}

func (c *Client) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, cancel := range c.active {
		cancel(context.Canceled)
	}
	c.account.Close()
	c.httpClient.CloseIdleConnections()
}

func (c *Client) Models(ctx context.Context) ([]Model, error) {
	ctx, done := c.track(ctx)
	defer done()
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	res, err := c.request(ctx, http.MethodGet, "/models", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	var catalog struct {
		Models []struct {
			Slug       string `json:"slug"`
			Name       string `json:"display_name"`
			Visibility string `json:"visibility"`
		} `json:"models"`
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil || json.Unmarshal(data, &catalog) != nil || catalog.Models == nil {
		return nil, errors.New("ChatGPT вернул некорректный каталог моделей")
	}

	models := make([]Model, 0, len(catalog.Models))
	seen := make(map[string]bool)
	for _, item := range catalog.Models {
		if item.Visibility != "list" || !model.ValidChatGPTModel(item.Slug) || seen[item.Slug] {
			continue
		}
		seen[item.Slug] = true
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = item.Slug
		}
		models = append(models, Model{ID: item.Slug, Name: name})
	}

	return models, nil
}

func (c *Client) request(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	token, err := c.account.Token(ctx)
	if err != nil {
		return nil, err
	}

	for attempt := 0; ; attempt++ {
		if token == "" {
			return nil, errors.New("подключите ChatGPT в настройках исполнителей")
		}

		req, err := http.NewRequestWithContext(ctx, method, "https://api.openai.com/v1"+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "text/event-stream")
		}

		res, err := c.httpClient.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}

			return nil, errors.New("не удалось подключиться к OpenAI. Проверьте соединение и повторите запрос")
		}

		if res.StatusCode == http.StatusOK {
			return res, nil
		}

		failure := readFailure(res)
		res.Body.Close()
		if res.StatusCode != http.StatusUnauthorized || attempt > 0 {
			return nil, failure
		}

		token, err = c.account.Refresh(ctx, token)
		if err != nil {
			return nil, fmt.Errorf("не удалось обновить вход ChatGPT: %w", err)
		}
	}
}
