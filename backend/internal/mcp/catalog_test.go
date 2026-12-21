package mcp

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCatalogRejectsMalformedSuccessResponses(t *testing.T) {
	repo := object{"repositoryId": "r"}
	doc := object{"artifactId": "a"}
	version := object{"artifactId": "a", "versionId": "v"}
	for _, tc := range []struct {
		tool string
		args object
		body string
	}{
		{"overview", object{}, `{"repositories":[],"executors":[]}`},
		{"overview", object{}, `{"repositories":[],"executors":{},"pipelines":[]}`},
		{"overview", object{}, `{"repositories":[{}],"executors":[],"pipelines":[]}`},
		{"list_templates", object{}, `{"templates":[]}`},
		{"list_templates", object{}, `[{"id":"invalid"}]`},
		{"list_models", object{}, `{"error":"unavailable"}`},
		{"list_models", object{}, `{"models":[null]}`},
		{"list_artifacts", repo, `{}`},
		{"list_artifacts", repo, `[{"id":"a","repositoryId":"other","name":"wrong","kind":"text","headVersionId":"v"}]`},
		{"artifact_versions", doc, `[false]`},
		{"artifact_versions", doc, `[{"id":"v","artifactId":"other","version":1}]`},
		{"get_artifact", version, `{"id":"v","artifactId":"a","version":1,"byteLength":5}`},
		{"get_artifact", version, `{"id":"v","artifactId":"a","version":1,"byteLength":0,"content":null}`},
		{"repository_context", repo, `{"branches":[]}`},
		{"repository_context", repo, `{"branches":[],"pullRequests":["broken"],"prError":""}`},
		{"project_context", repo, `{"repositoryId":"other","revision":0,"instructions":"","artifacts":[]}`},
		{"project_context", repo, `{"repositoryId":"r","revision":0,"instructions":""}`},
		{"project_context", repo, `{"repositoryId":"r","revision":"one","instructions":"","artifacts":[]}`},
	} {
		t.Run(tc.tool, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, tc.body) }))
			defer server.Close()
			connect(t, server.URL, Permissions{}).failure(t, tc.tool, tc.args, "Flowline")
		})
	}
}

func TestCatalogEmptyListsAndOmittedEmptyDocument(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/repositories/r/context":
			io.WriteString(w, `{"branches":[],"pullRequests":null,"prError":"offline"}`)
		case "/api/repositories/r/project-context":
			io.WriteString(w, `{"id":"","repositoryId":"r","revision":0,"instructions":"","artifacts":null}`)
		case "/api/artifacts/a/versions/v":
			io.WriteString(w, `{"id":"v","artifactId":"a","version":1,"byteLength":0}`)
		default:
			io.WriteString(w, "[]")
		}
	}))
	defer server.Close()
	s := connect(t, server.URL, Permissions{})
	repo := object{"repositoryId": "r"}
	s.call(t, "list_templates", object{})
	s.call(t, "list_artifacts", repo)
	s.call(t, "project_context", repo)
	if context := s.call(t, "repository_context", repo); context["prError"] != "offline" {
		t.Fatal(context)
	}
	if doc := s.call(t, "get_artifact", object{"artifactId": "a", "versionId": "v"}); doc["content"] != "" {
		t.Fatal(doc)
	}
}

func TestCatalogReadsActualArtifactVersion(t *testing.T) {
	server, store, repo := service(t)
	version, err := store.CreateArtifact(repo.ID, "Спецификация", "markdown", "# План")
	if err != nil {
		t.Fatal(err)
	}

	s := connect(t, server.URL, Permissions{})
	list := s.call(t, "list_artifacts", object{"repositoryId": repo.ID})
	if item := asObject(list["artifacts"].([]any)[0]); item["headVersionId"] != version.ID {
		t.Fatal(item)
	}
	history := s.call(t, "artifact_versions", object{"artifactId": version.ArtifactID})
	if item := asObject(history["versions"].([]any)[0]); item["id"] != version.ID || item["content"] != nil {
		t.Fatal(item)
	}
	doc := s.call(t, "get_artifact", object{"artifactId": version.ArtifactID, "versionId": version.ID})
	if doc["content"] != version.Content {
		t.Fatal(doc)
	}
}
