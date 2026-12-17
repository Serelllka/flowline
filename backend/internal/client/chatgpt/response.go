package chatgpt

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
)

var ErrUsageLimit = errors.New("Достигнут лимит использования ChatGPT для Flowline. Проверьте лимиты в настройках ChatGPT и продолжите с этого блока")

type apiError struct {
	Code  string `json:"code"`
	Param string `json:"param"`
}

var safeDiagnostic = regexp.MustCompile(`^[a-zA-Z0-9._\[\]-]{1,120}$`)

func (e apiError) failure(status int, requestID string) error {
	var reason error
	switch e.Code {
	case "subscription_sharing_usage_limit_exceeded":
		reason = ErrUsageLimit
	case "subscription_sharing_user_not_eligible":
		reason = errors.New("для этого аккаунта или рабочего пространства недоступна подписка ChatGPT в приложениях")
	case "subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable":
		reason = errors.New("не удалось проверить доступ к подписке ChatGPT. Повторите позже")
	case "subscription_sharing_unsupported_capability":
		reason = errors.New("запрошенная возможность недоступна по подписке ChatGPT")
	default:
		switch status {
		case 401:
			reason = errors.New("ChatGPT отклонил авторизацию. Переподключите аккаунт")
		case 403:
			reason = errors.New("нет доступа к ChatGPT. Проверьте разрешения аккаунта и доступность модели")
		case 429:
			reason = errors.New("слишком много запросов к ChatGPT. Повторите позже")
		case 503:
			reason = errors.New("ChatGPT временно недоступен. Повторите позже")
		default:
			reason = errors.New("ChatGPT не выполнил запрос")
		}
	}

	details := []string{}
	if status != 0 {
		details = append(details, fmt.Sprintf("HTTP %d", status))
	}
	for _, s := range []string{e.Code, e.Param, requestID} {
		if safeDiagnostic.MatchString(s) {
			details = append(details, s)
		}
	}
	if len(details) == 0 {
		return reason
	}

	return fmt.Errorf("%w (%s)", reason, strings.Join(details, ", "))
}

func readFailure(res *http.Response) error {
	var body struct {
		Error apiError `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&body)

	return body.Error.failure(res.StatusCode, res.Header.Get("X-Request-Id"))
}

type event struct {
	Type     string   `json:"type"`
	Delta    string   `json:"delta"`
	Code     string   `json:"code"`
	Param    string   `json:"param"`
	Error    apiError `json:"error"`
	Response struct {
		Status string   `json:"status"`
		Error  apiError `json:"error"`
		Output []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
	} `json:"response"`
}

func (e *event) finalText() (string, error) {
	if e.Response.Status != "" && e.Response.Status != "completed" {
		return "", errors.New("ChatGPT не подтвердил завершение ответа")
	}

	var text strings.Builder
	for _, item := range e.Response.Output {
		if item.Type != "message" {
			continue
		}
		for _, part := range item.Content {
			switch part.Type {
			case "refusal":
				return "", errors.New("ChatGPT отказался выполнять запрос")
			case "output_text":
				text.WriteString(part.Text)
			}
		}
	}

	return text.String(), nil
}

func readStream(r io.Reader, requestID string) (string, error) {
	const resultLimit = 4 << 20
	const eventLimit = 8 << 20
	scanner := bufio.NewScanner(io.LimitReader(r, 64<<20))
	scanner.Buffer(make([]byte, 16<<10), eventLimit)
	var data bytes.Buffer
	var deltas strings.Builder

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) != 0 {
			if value, ok := bytes.CutPrefix(line, []byte("data:")); ok {
				if data.Len()+len(value) > eventLimit {
					return "", errors.New("слишком большое событие ChatGPT")
				}
				data.Write(bytes.TrimPrefix(value, []byte(" ")))
				data.WriteByte('\n')
			}
			continue
		}
		if data.Len() == 0 {
			continue
		}

		var e event
		if json.Unmarshal(data.Bytes(), &e) != nil {
			return "", errors.New("неверный формат события ChatGPT")
		}
		data.Reset()

		switch e.Type {
		case "response.output_text.delta":
			if deltas.Len()+len(e.Delta) > resultLimit {
				return "", errors.New("результат ChatGPT превышает 4 MiB")
			}
			deltas.WriteString(e.Delta)
		case "response.refusal.delta", "response.refusal.done":
			return "", errors.New("ChatGPT отказался выполнять запрос")
		case "response.failed", "response.incomplete", "error":
			failure := e.Response.Error
			if failure.Code == "" {
				failure = e.Error
			}
			if failure.Code == "" {
				failure = apiError{Code: e.Code, Param: e.Param}
			}
			if failure.Code == "" {
				failure.Code = e.Type
			}

			return "", failure.failure(0, requestID)
		case "response.completed":
			text, err := e.finalText()
			if err != nil {
				return "", err
			}
			if text == "" {
				text = deltas.String()
			}
			if text == "" || len(text) > resultLimit {
				return "", errors.New("ChatGPT вернул пустой или слишком большой результат")
			}

			return text, nil
		}
	}

	return "", errors.New("поток ChatGPT прерван до подтверждения результата")
}
