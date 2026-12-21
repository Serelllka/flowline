package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type client struct {
	base        string
	http        *http.Client
	permissions Permissions
}

func newClient(raw string, permissions Permissions) (*client, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil || u.Opaque != "" ||
		(u.EscapedPath() != "" && u.EscapedPath() != "/") || u.RawQuery != "" || u.ForceQuery || strings.Contains(raw, "#") {
		return nil, errors.New("--url должен содержать только http://loopback:порт")
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	if err != nil || port == 0 || !net.ParseIP(host).IsLoopback() {
		return nil, errors.New("--url требует loopback-адрес и порт, например http://127.0.0.1:4173")
	}

	transport := &http.Transport{
		DialContext:     (&net.Dialer{Timeout: 4 * time.Second}).DialContext,
		IdleConnTimeout: 30 * time.Second,
	}
	return &client{
		base:        "http://" + net.JoinHostPort(host, u.Port()),
		permissions: permissions,
		http: &http.Client{
			Transport:     transport,
			Timeout:       60 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

func (c *client) request(ctx context.Context, method, path string, body any, headers http.Header) (any, error) {
	var payload io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		if len(data) > 2<<20 {
			return nil, errors.New("тело запроса Flowline больше 2 МиБ")
		}
		payload = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/api/"+path, payload)
	if err != nil {
		return nil, err
	}
	for name, values := range headers {
		req.Header[name] = values
	}
	req.Header.Set("Accept", "application/json")
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Flowline-Request", "1")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("Flowline не ответил на %s. Проверьте make run и --url. Перед повтором записи или запуска проверьте состояние в Flowline: %w", c.base, err)
	}
	defer resp.Body.Close()

	const maxResponse = 64 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxResponse {
		return nil, errors.New("ответ Flowline превысил 64 МиБ")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var failure struct {
			Message string   `json:"error"`
			Details []string `json:"details"`
		}
		if json.Unmarshal(data, &failure) != nil || failure.Message == "" {
			failure.Message = http.StatusText(resp.StatusCode)
		}
		return nil, fmt.Errorf("Flowline HTTP %d: %s", resp.StatusCode, strings.Join(append([]string{failure.Message}, failure.Details...), " · "))
	}
	if !json.Valid(data) {
		return nil, errors.New("Flowline вернул некорректный JSON. Проверьте --url и версию сервиса")
	}

	var value any
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}

	return value, nil
}

func (c *client) get(ctx context.Context, path string) (any, error) {
	return c.request(ctx, http.MethodGet, path, nil, nil)
}

func (c *client) post(ctx context.Context, path string, body any) (any, error) {
	return c.request(ctx, http.MethodPost, path, body, nil)
}
