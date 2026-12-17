package codexagent

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
)

type message struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Error  json.RawMessage `json:"error"`
	Result struct {
		UserAgent string `json:"userAgent"`
		CWD       string `json:"cwd"`
		Approval  string `json:"approvalPolicy"`
		Provider  string `json:"modelProvider"`
		Model     string `json:"model"`
		Sandbox   struct {
			Type          string   `json:"type"`
			WritableRoots []string `json:"writableRoots"`
			Network       bool     `json:"networkAccess"`
		} `json:"sandbox"`
		Thread struct {
			ID        string `json:"id"`
			Ephemeral bool   `json:"ephemeral"`
		} `json:"thread"`
		Turn turn `json:"turn"`
	} `json:"result"`
	Params struct {
		ThreadID string `json:"threadId"`
		TurnID   string `json:"turnId"`
		Turn     turn   `json:"turn"`
		Item     struct {
			Type  string `json:"type"`
			Text  string `json:"text"`
			Phase string `json:"phase"`
		} `json:"item"`
	} `json:"params"`
}

type turn struct {
	ID     string          `json:"id"`
	Status string          `json:"status"`
	Error  json.RawMessage `json:"error"`
}

type params map[string]any

func exchange(in io.Writer, out io.Reader, cwd, prompt, modelName string, schema json.RawMessage, log func(string)) (string, error) {
	encoder := json.NewEncoder(in)
	send := func(method string, id int, p params) error {
		req := params{"method": method, "params": p}
		if id != 0 {
			req["id"] = id
		}
		return encoder.Encode(req)
	}

	if err := send("initialize", 1, params{"clientInfo": params{"name": "Flowline", "title": "Flowline", "version": "1.0.0"}}); err != nil {
		return "", err
	}

	scanner := bufio.NewScanner(out)
	scanner.Buffer(nil, 8<<20)
	var threadID, turnID, answer string
	expected := "1"
	for scanner.Scan() {
		var msg message
		if err := json.Unmarshal(scanner.Bytes(), &msg); err != nil {
			return "", errors.New("некорректное сообщение Codex")
		}
		if len(msg.ID) > 0 {
			if msg.Method != "" {
				return "", errors.New("Codex запросил интерактивное действие, выполнение остановлено")
			}
			if string(msg.ID) != expected {
				return "", errors.New("неожиданный ответ Codex")
			}
			if hasError(msg.Error) {
				return "", failure(msg.Error)
			}

			result := msg.Result
			switch expected {
			case "1":
				if result.UserAgent == "" {
					return "", errors.New("не удалось инициализировать Codex")
				}
				if err := send("initialized", 0, params{}); err != nil {
					return "", err
				}
				if err := send("thread/start", 2, params{
					"cwd": cwd, "model": modelName, "modelProvider": provider, "ephemeral": true,
					"sandbox": "workspace-write", "approvalPolicy": "never",
				}); err != nil {
					return "", err
				}
				expected = "2"
			case "2":
				threadID = result.Thread.ID
				if threadID == "" || !result.Thread.Ephemeral || !sameDirectory(cwd, result.CWD) ||
					result.Provider != provider || result.Model != modelName || result.Approval != "never" ||
					result.Sandbox.Type != "workspaceWrite" || result.Sandbox.Network || len(result.Sandbox.WritableRoots) != 0 {
					return "", errors.New("Codex не подтвердил модель, рабочее дерево или настройки изоляции")
				}
				if err := send("turn/start", 3, params{
					"threadId": threadID, "input": []params{{"type": "text", "text": prompt}}, "outputSchema": schema,
				}); err != nil {
					return "", err
				}
				expected = "3"
			case "3":
				turnID = result.Turn.ID
				if turnID == "" {
					return "", errors.New("Codex не подтвердил запуск агента")
				}
				expected = ""
			}
			continue
		}

		p := msg.Params
		if turnID == "" || p.ThreadID != threadID {
			continue
		}
		switch msg.Method {
		case "item/completed":
			if p.TurnID != turnID {
				continue
			}
			switch p.Item.Type {
			case "agentMessage":
				if p.Item.Phase == "" || p.Item.Phase == "final_answer" {
					answer = p.Item.Text
				}
			case "commandExecution":
				if log != nil {
					log("Codex завершил команду\n")
				}
			case "fileChange":
				if log != nil {
					log("Codex обработал изменения файлов\n")
				}
			}
		case "turn/completed":
			if p.Turn.ID != turnID {
				continue
			}
			if p.Turn.Status != "completed" || hasError(p.Turn.Error) {
				return "", failure(p.Turn.Error)
			}
			if strings.TrimSpace(answer) == "" {
				return "", errors.New("Codex не вернул итоговый ответ")
			}

			return answer, nil
		}
	}

	if scanner.Err() != nil {
		return "", errors.New("не удалось прочитать сообщение Codex или оно превышает 8 МиБ")
	}

	return "", errors.New("Codex закрыл соединение до завершения блока. Проверьте версию Codex CLI")
}

func sameDirectory(a, b string) bool {
	x, err := os.Stat(a)
	if err != nil {
		return false
	}
	y, err := os.Stat(b)

	return err == nil && x.IsDir() && os.SameFile(x, y)
}

func hasError(value json.RawMessage) bool { return len(value) > 0 && string(value) != "null" }

func failure(data json.RawMessage) error {
	text := strings.ToLower(string(data))
	switch {
	case strings.Contains(text, "subscription_sharing_usage_limit_exceeded"), strings.Contains(text, "usagelimitexceeded"), strings.Contains(text, "usage_limit_reached"):
		return ErrUsageLimit
	case strings.Contains(text, "unauthorized"), strings.Contains(text, "invalid_token"), strings.Contains(text, "401"):
		return ErrUnauthorized
	case strings.Contains(text, "modelnotfound"), strings.Contains(text, "model_not_found"):
		return errors.New("выбранная модель недоступна для агента")
	case strings.Contains(text, "429"):
		return errors.New("слишком много запросов к ChatGPT, повторите позже")
	default:
		return errors.New("сеанс Codex завершился с ошибкой или был прерван")
	}
}
