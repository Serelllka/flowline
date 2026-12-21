package httpjson

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"

	"flowline/internal/cli/process"
	"flowline/internal/repository/sqlite"
)

func Write(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func Error(w http.ResponseWriter, status int, err error) {
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		status = http.StatusRequestEntityTooLarge
	case errors.Is(err, sql.ErrNoRows):
		status = http.StatusNotFound
	case errors.Is(err, sqlite.ErrPipelinePrecondition):
		status = http.StatusPreconditionFailed
	case errors.Is(err, sqlite.ErrConflict), errors.Is(err, sqlite.ErrImmutable):
		status = http.StatusConflict
	case errors.Is(err, sqlite.ErrInvalid):
		status = http.StatusBadRequest
	}

	Write(w, status, map[string]string{"error": process.Redact(err.Error())})
}

func Read(w http.ResponseWriter, r *http.Request, value any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		Error(w, http.StatusBadRequest, fmt.Errorf("неверный JSON: %w", err))
		return false
	}

	if err := decoder.Decode(new(any)); err != io.EOF {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			Error(w, http.StatusRequestEntityTooLarge, err)
			return false
		}

		Error(w, http.StatusBadRequest, errors.New("ожидается один JSON-объект"))
		return false
	}

	return true
}
