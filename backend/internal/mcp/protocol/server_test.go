package protocol_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"flowline/internal/mcp/protocol"
)

const initMessage = `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"client","version":"1"}}}`
const meta = `"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}`
const guide = "# Agent\n\nТестовая инструкция"

type reply struct {
	JSONRPC string
	ID      json.RawMessage
	Result  map[string]any
	Error   *struct {
		Code int
		Data map[string]any
	}
}

func exchange(t *testing.T, tools []protocol.Tool, lines ...string) map[string]reply {
	t.Helper()
	var out bytes.Buffer
	if err := protocol.Serve(t.Context(), strings.NewReader(strings.Join(lines, "\n")), &out, tools, guide); err != nil {
		t.Fatal(err)
	}
	got := map[string]reply{}
	for line := range strings.Lines(out.String()) {
		var r reply
		if err := json.Unmarshal([]byte(line), &r); err != nil || r.JSONRPC != "2.0" || (r.Error == nil) == (r.Result == nil) || !strings.HasSuffix(line, "\n") {
			t.Fatalf("bad stdio reply %q (%v)", line, err)
		}
		if _, ok := got[string(r.ID)]; ok {
			t.Fatalf("duplicate response %s", line)
		}
		got[string(r.ID)] = r
	}

	return got
}

func TestLegacy(t *testing.T) {
	for _, v := range []string{"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "unknown"} {
		got := exchange(t, nil, strings.Replace(initMessage, "2025-11-25", v, 1),
			`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
			`{"jsonrpc":"2.0","method":"notifications/other"}`,
			`{"jsonrpc":"2.0","id":"p","method":"ping"}`,
			`{"jsonrpc":"2.0","id":1,"method":"resources/list"}`,
			`{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"flowline://guide"}}`,
			`{"jsonrpc":"2.0","id":3,"method":"resources/templates/list"}`,
			`{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"file:///tmp/not-allowed"}}`)
		if v == "unknown" {
			v = "2025-11-25"
		}
		if len(got) != 6 || got["0"].Result["protocolVersion"] != v || got[`"p"`].Result == nil || len(got[`"p"`].Result) != 0 {
			t.Fatal(got)
		}
		if got["1"].Result["resources"].([]any)[0].(map[string]any)["uri"] != "flowline://guide" || got["2"].Result["contents"].([]any)[0].(map[string]any)["text"] != guide || len(got["3"].Result["resourceTemplates"].([]any)) != 0 || got["4"].Error.Code != -32002 {
			t.Fatal(got)
		}
	}
}

func TestStateless(t *testing.T) {
	got := exchange(t, nil,
		`{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{`+meta+`}}`,
		`{"jsonrpc":"2.0","id":2,"method":"server/discover","params":{`+meta+`}}`,
		`{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{`+meta+`,"uri":"other://resource"}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":5,"method":"server/discover","params":{`+strings.Replace(meta, "2026-07-28", "2099-12-01", 1)+`}}`,
		`{"jsonrpc":"2.0","id":6,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}`)
	for _, id := range []string{"1", "2"} {
		r := got[id].Result
		if r["resultType"] != "complete" || r["_meta"].(map[string]any)["io.modelcontextprotocol/serverInfo"] == nil {
			t.Fatal(r)
		}
	}
	if got["2"].Result["supportedVersions"].([]any)[0] != "2026-07-28" || got["5"].Error.Code != -32022 || got["5"].Error.Data["requested"] != "2099-12-01" {
		t.Fatal(got)
	}
	for _, id := range []string{"3", "4", "6"} {
		if got[id].Error.Code != -32602 {
			t.Fatal(got[id])
		}
	}
}

func TestTools(t *testing.T) {
	tools := []protocol.Tool{{Name: "read", ReadOnly: true, Description: "Read", InputSchema: map[string]any{"type": "object"}, Call: func(ctx context.Context, args json.RawMessage) (any, error) {
		if string(args) == "{}" {
			return nil, errors.New("access denied")
		}
		return []json.RawMessage{args}, nil
	}}}
	got := exchange(t, tools, initMessage,
		`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":9007199254740993,"method":"tools/call","params":{"name":"read","arguments":{"value":9007199254740993}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read"}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"unknown"}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read","arguments":[]}}`,
		`{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"read access"}}`)
	info := got["1"].Result["tools"].([]any)[0].(map[string]any)
	if info["name"] != "read" || info["annotations"].(map[string]any)["readOnlyHint"] != true || info["inputSchema"] == nil {
		t.Fatal(info)
	}
	ok := got["9007199254740993"].Result
	if ok["isError"] != false || ok["structuredContent"].(map[string]any)["items"] == nil || ok["content"].([]any)[0].(map[string]any)["text"] != `{"items":[{"value":9007199254740993}]}` {
		t.Fatal(ok)
	}
	if got["3"].Result["isError"] != true || got["3"].Result["content"].([]any)[0].(map[string]any)["text"] != "access denied" {
		t.Fatal(got["3"])
	}
	for _, id := range []string{"4", "5", "6"} {
		if got[id].Error.Code != -32602 {
			t.Fatal(got[id])
		}
	}
}

func TestMalformedAndNotifications(t *testing.T) {
	for _, line := range []string{`[]`, `{"jsonrpc":"2.0","method":"ping","id":null}`, `{"method":"ping","id":1}`, `{"jsonrpc":"2.0","method":"ping","id":1.1}`} {
		if got := exchange(t, nil, line); got["null"].Error.Code != -32600 {
			t.Fatal(got)
		}
	}
	got := exchange(t, nil, `{"truncated"`, initMessage, `{"jsonrpc":"2.0","method":"tools/call","params":{"name":"mutate"}}`, `{"jsonrpc":"2.0","id":2,"method":"not/a/method"}`, `{"jsonrpc":"2.0","id":3,"method":"ping","params":[]}`)
	if len(got) != 4 || got["null"].Error.Code != -32700 || got["2"].Error.Code != -32601 || got["3"].Error.Code != -32602 {
		t.Fatal(got)
	}
}

func TestCancellation(t *testing.T) {
	tools := []protocol.Tool{{Name: "wait", Call: func(ctx context.Context, _ json.RawMessage) (any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}}}
	got := exchange(t, tools, initMessage,
		`{"jsonrpc":"2.0","id":"slow","method":"tools/call","params":{"name":"wait"}}`,
		`{"jsonrpc":"2.0","id":"slow","method":"tools/call","params":{"name":"wait"}}`,
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"slow"}}`,
		`{"jsonrpc":"2.0","id":1,"method":"ping"}`)
	if len(got) != 3 || got["null"].Error.Code != -32600 || got["1"].Result == nil {
		t.Fatal(got)
	}
}

func TestLongLineAndEOF(t *testing.T) {
	longID := strings.Repeat("x", 80<<10)
	got := exchange(t, nil, `{"jsonrpc":"2.0","id":"`+longID+`","method":"ping"}`)
	if len(got) != 1 || got[`"`+longID+`"`].Result == nil {
		t.Fatal("lost response for large message without final newline")
	}
	if len(exchange(t, nil)) != 0 {
		t.Fatal("unexpected output on empty stdin")
	}
}

type closedWriter struct{}

func (closedWriter) Write([]byte) (int, error) {
	return 0, errors.ErrUnsupported
}

func TestWriteFailureStopsProcessing(t *testing.T) {
	in := strings.NewReader(initMessage + "\n" + `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"never"}}`)
	err := protocol.Serve(t.Context(), in, closedWriter{}, []protocol.Tool{{Name: "never", Call: func(context.Context, json.RawMessage) (any, error) {
		t.Error("ran a tool after output failed")
		return nil, nil
	}}}, guide)
	if !errors.Is(err, errors.ErrUnsupported) {
		t.Fatal(err)
	}
}
