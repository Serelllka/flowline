package create_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	artifactcreate "flowline/internal/api/http/handler/artifact/create"
	"flowline/internal/api/http/handler/artifact/createversion"
	"flowline/internal/api/http/handler/artifact/getversion"
	"flowline/internal/api/http/handler/artifact/list"
	"flowline/internal/api/http/handler/artifact/versions"
	contextget "flowline/internal/api/http/handler/projectcontext/get"
	contextsave "flowline/internal/api/http/handler/projectcontext/save"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

func fixture(t *testing.T) (*sqlite.Store, *http.ServeMux) {
	t.Helper()
	store, err := sqlite.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })

	if err := store.SaveRepository(model.Repository{ID: "repo", Name: "Project", Path: "/tmp/flowline-handler-test"}); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.Handle("GET /repositories/{id}/project-context", contextget.New(store))
	mux.Handle("PUT /repositories/{id}/project-context", contextsave.New(store))
	mux.Handle("GET /repositories/{id}/artifacts", list.New(store))
	mux.Handle("POST /repositories/{id}/artifacts", artifactcreate.New(store))
	mux.Handle("GET /artifacts/{id}/versions", versions.New(store))
	mux.Handle("POST /artifacts/{id}/versions", createversion.New(store))
	mux.Handle("GET /artifacts/{id}/versions/{versionId}", getversion.New(store))

	return store, mux
}

func call(t *testing.T, handler http.Handler, method, path, body string, status int) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(method, path, strings.NewReader(body)))
	if response.Code != status {
		t.Fatalf("%s %s: status %d, want %d: %s", method, path, response.Code, status, response.Body.String())
	}

	return response
}

func TestContextAndArtifactRoutesPinImmutableVersions(t *testing.T) {
	_, mux := fixture(t)
	call(t, mux, "GET", "/repositories/repo/project-context", "", 200)
	response := call(t, mux, "POST", "/repositories/repo/artifacts", `{"name":"Spec","kind":"json","content":"{\"number\":9007199254740993}"}`, 201)
	var first model.ArtifactVersion
	if err := json.Unmarshal(response.Body.Bytes(), &first); err != nil {
		t.Fatal(err)
	}

	body, err := json.Marshal(map[string]any{"expectedRevision": 0, "instructions": "Use spec", "artifacts": []model.ArtifactBinding{{Name: "spec", VersionID: first.ID}}})
	if err != nil {
		t.Fatal(err)
	}
	call(t, mux, "PUT", "/repositories/repo/project-context", string(body), 200)
	call(t, mux, "PUT", "/repositories/repo/project-context", string(body), 409)

	versionBody, err := json.Marshal(map[string]string{"content": `{"number":2}`, "expectedHeadVersionId": first.ID, "baseVersionId": first.ID})
	if err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/artifacts/"+first.ArtifactID+"/versions", string(versionBody), 201)
	call(t, mux, "POST", "/artifacts/"+first.ArtifactID+"/versions", string(versionBody), 409)

	old := call(t, mux, "GET", "/artifacts/"+first.ArtifactID+"/versions/"+first.ID, "", 200)
	if !strings.Contains(old.Body.String(), "9007199254740993") {
		t.Fatal("old version content lost precision or changed")
	}
	context := call(t, mux, "GET", "/repositories/repo/project-context", "", 200)
	if !strings.Contains(context.Body.String(), first.ID) {
		t.Fatal("context no longer pins original version")
	}
	metadata := call(t, mux, "GET", "/artifacts/"+first.ArtifactID+"/versions", "", 200)
	if strings.Contains(metadata.Body.String(), "9007199254740993") {
		t.Fatal("metadata unexpectedly includes artifact content")
	}
	call(t, mux, "GET", "/repositories/repo/artifacts", "", 200)
}

func TestMissingIdentitiesAndStrictBodies(t *testing.T) {
	store, mux := fixture(t)
	for _, path := range []string{"/repositories/missing/project-context", "/repositories/missing/artifacts", "/artifacts/missing/versions", "/artifacts/missing/versions/missing"} {
		call(t, mux, "GET", path, "", 404)
	}

	for _, route := range []struct{ method, path string }{
		{"PUT", "/repositories/repo/project-context"},
		{"POST", "/repositories/repo/artifacts"},
		{"POST", "/artifacts/missing/versions"},
	} {
		for _, body := range []string{`{"unknown":true}`, `{} {}`, `{"content":`} {
			call(t, mux, route.method, route.path, body, 400)
		}
	}

	artifacts, err := store.Artifacts("repo")
	if err != nil || len(artifacts) != 0 {
		t.Fatalf("rejected request mutated store: %+v, %v", artifacts, err)
	}
}

func TestArtifactContentValidationUsesStore(t *testing.T) {
	_, mux := fixture(t)
	call(t, mux, "POST", "/repositories/repo/artifacts", `{"name":"Broken","kind":"json","content":"not json"}`, 400)
	call(t, mux, "POST", "/repositories/repo/artifacts", `{"name":"Secret","kind":"json","content":"{\"api_key\":\"private-value\"}"}`, 400)
}
