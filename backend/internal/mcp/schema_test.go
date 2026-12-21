package mcp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestGraphArguments(t *testing.T) {
	schema := fields(object{"pipeline": graphSchema()}, "pipeline")
	valid := `{"pipeline":{"id":"p","name":"P","nodes":[{"id":"a","name":"A","type":"","inputs":null,"outputs":[{"id":"r","name":"result"}]}],"edges":[]}}`
	for _, test := range []struct{ old, replacement, path string }{
		{`,"edges":[]`, "", "pipeline.edges"},
		{`"edges":[]`, `"edges":null`, "pipeline.edges"},
		{`"edges":[]`, `"edges":[{"from":"a","to":"b","loop":"true"}]`, "pipeline.edges[0].loop"},
		{`"type":""`, `"Command":"noop"`, "pipeline.nodes[0].Command"},
		{`"type":"",`, "", "pipeline.nodes[0].type"},
		{`"type":""`, `"type":"invalid"`, "pipeline.nodes[0].type"},
		{`"type":""`, `"type":"cmd","maxIterations":101`, "pipeline.nodes[0].maxIterations"},
		{`"inputs":null`, `"inputs":{"msg":{"nodeId":"other"}}`, "pipeline.nodes[0].inputs.msg.outputId"},
		{`"inputs":null`, `"inputs":{"msg":null}`, "pipeline.nodes[0].inputs.msg"},
		{`"inputs":null`, `"inputs":[]`, "pipeline.nodes[0].inputs"},
		{`"inputs":null`, `"x":"2.5"`, "pipeline.nodes[0].x"},
		{`"inputs":null`, `"inputJson":{}`, "pipeline.nodes[0].inputJson"},
		{`"id":"r"`, `"id":"../r"`, "pipeline.nodes[0].outputs[0].id"},
		{`"id":"r"`, `"id":"r","source":"bad"`, "pipeline.nodes[0].outputs[0].source"},
		{`"id":"r"`, `"id":"r","extra":false`, "pipeline.nodes[0].outputs[0].extra"},
	} {
		raw := strings.Replace(valid, test.old, test.replacement, 1)
		if _, err := arguments([]byte(raw), schema); err == nil || !strings.Contains(err.Error(), test.path) {
			t.Errorf("%s: expected %s, got %v", raw, test.path, err)
		}
	}

	for _, fields := range []string{
		`"inputs":null`, `"prompt":""`, `"inputs":{"msg":{"nodeId":"other","outputId":"r"}}`,
		`"inputJson":"{{other.result}}"`, `"inputJson":"{ \"x\":9007199254740993 }"`, `"x":1.235`,
	} {
		raw := strings.Replace(valid, `"inputs":null`, fields, 1)
		args, err := arguments([]byte(raw), schema)
		if err != nil {
			t.Fatal(err)
		}
		encoded, err := json.Marshal(args)
		if err != nil || !strings.Contains(string(encoded), fields) {
			t.Errorf("lost input %s: %s (%v)", fields, encoded, err)
		}
	}
}

func TestOverrideArguments(t *testing.T) {
	schema := continuationSchema(false)
	for _, test := range []struct{ override, field string }{
		{`{"inputJson":""}`, ""}, {`{"prompt":"test","artifactInputs":[]}`, ""},
		{`{"inputJson":{}}`, "inputJson"}, {`{"command":"echo 1"}`, "command"},
		{`{"artifactInputs":[{"name":"doc","versionId":"../v"}]}`, "artifactInputs[0].versionId"},
	} {
		raw := `{"runId":"r","checkpointId":"cp","startNodeId":"n","overrides":{"nodes":{"n":` + test.override + `}}}`
		_, err := arguments([]byte(raw), schema)
		if test.field == "" && err != nil || test.field != "" && (err == nil || !strings.Contains(err.Error(), "overrides.nodes.n."+test.field)) {
			t.Errorf("override %s: %v", test.override, err)
		}
	}
}

func TestOptionalBooleanAndLimit(t *testing.T) {
	schema := fields(object{"includeSnapshot": object{"type": "boolean"}, "limit": object{"type": "integer", "minimum": 1, "maximum": 100}})
	for _, raw := range []string{`{"includeSnapshot":null}`, `{"includeSnapshot":"false"}`, `{"includeSnapshot":0}`, `{"limit":1.5}`, `{"limit":0}`, `{"limit":101}`, `{"unknown":true}`, `{}{}`} {
		if _, err := arguments([]byte(raw), schema); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	for _, raw := range []string{`{"limit":1}`, `{"limit":1,"includeSnapshot":true}`, `{"limit":1,"includeSnapshot":false}`} {
		args, err := arguments([]byte(raw), schema)
		if err != nil || args["limit"] != 1 {
			t.Fatalf("%s: %v %v", raw, args, err)
		}
	}
}

func TestTopLevelStrings(t *testing.T) {
	schema := fields(object{"pipeline": graphSchema(), "branch": text("branch"), "expectedUpdatedAt": version})
	for _, test := range []struct{ raw, key string }{
		{`{"pipeline":{"id":"../x"}}`, "pipeline.id"},
		{`{"branch":"   "}`, "branch"},
		{`{"expectedUpdatedAt":"not a date"}`, "expectedUpdatedAt"},
	} {
		if _, err := arguments([]byte(test.raw), schema); err == nil || !strings.Contains(err.Error(), test.key) {
			t.Errorf("%s: %v", test.raw, err)
		}
	}
}
