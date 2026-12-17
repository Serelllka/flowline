package sqlite

import (
	"errors"
	"fmt"
	"time"
)

var (
	ErrConflict  = errors.New("сохранённая версия изменилась")
	ErrInvalid   = errors.New("некорректные данные")
	ErrImmutable = errors.New("сохранённые факты неизменяемы")
)

func invalid(message string) error { return fmt.Errorf("%w: %s", ErrInvalid, message) }

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// transaction requires the store mutex; nested transactions are not supported.
func (s *Store) transaction(fn func() error) (err error) {
	if err = s.execScript("BEGIN IMMEDIATE;"); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = s.execScript("ROLLBACK;")
		}
	}()

	if err = fn(); err != nil {
		return err
	}

	return s.execScript("COMMIT;")
}
