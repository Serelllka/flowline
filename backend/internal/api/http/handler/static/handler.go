package static

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"flowline/internal/api/http/httpjson"
)

func New(frontend string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}

		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}

		switch name {
		case "index.html", "styles.css", "app.js", "icons.js", "graph.js", "executor-config.js",
			"chatgpt.js", "templates.js", "development.js", "loops.js", "project-library.js",
			"node-artifacts.js", "run-continuation.js", "inspector-tabs.js", "inspector-tabs.css",
			"prompt-mentions.js", "prompt-mentions.css", "block-settings.css":
		default:
			http.NotFound(w, r)
			return
		}

		path := filepath.Join(frontend, name)
		if _, err := os.Stat(path); err != nil {
			httpjson.Error(w, 503, errors.New("файлы интерфейса не найдены; проверьте --frontend"))
			return
		}

		http.ServeFile(w, r, path)
	}
}
