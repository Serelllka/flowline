package static

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestIndexAssetsAreServed(t *testing.T) {
	frontend := filepath.Join("..", "..", "..", "..", "..", "..", "frontend")
	serve := New(frontend)
	get := func(url string) string {
		t.Helper()
		w := httptest.NewRecorder()
		serve(w, httptest.NewRequest(http.MethodGet, url, nil))
		if w.Code != http.StatusOK || w.Body.Len() == 0 {
			t.Errorf("%s: HTTP %d (%d bytes)", url, w.Code, w.Body.Len())
		}

		return w.Body.String()
	}

	index := get("/")
	resources := regexp.MustCompile(`(?i)<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)\s*=\s*["']([^"']+)["']`)
	assets := resources.FindAllStringSubmatch(index, -1)
	if len(assets) == 0 {
		t.Fatal("index has no assets")
	}

	for _, asset := range assets {
		get("/" + strings.TrimPrefix(asset[1], "/"))
	}

	for _, path := range []string{"/graph.test.cjs", "/../README.md", "/settings.json"} {
		w := httptest.NewRecorder()
		serve(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("unexpected access to %s", path)
		}
	}
}
