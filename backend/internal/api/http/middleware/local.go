package middleware

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"

	"flowline/internal/api/http/httpjson"
)

func LocalOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		w.Header().Set("Cache-Control", "no-store")

		host := r.Host
		if parsed, _, err := net.SplitHostPort(host); err == nil {
			host = parsed
		}

		ip := net.ParseIP(host)
		if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			httpjson.Error(w, http.StatusForbidden, errors.New("доступ разрешён только через loopback"))
			return
		}

		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || u.Scheme != "http" || u.Host != r.Host {
				httpjson.Error(w, http.StatusForbidden, errors.New("запрос с другого сайта запрещён"))
				return
			}
		}

		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("X-Flowline-Request") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				httpjson.Error(w, http.StatusForbidden, errors.New("ожидается локальный JSON-запрос Flowline"))
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}
