package chatcompletion

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"flowline/internal/cli/process"
	"flowline/internal/model"
	"flowline/internal/repository/worktreefile"
)

// safeWorktreePath retains the existing API policy while sharing it with artifacts.
func safeWorktreePath(root, relative string) (string, error) {
	return worktreefile.Path(root, relative)
}

func executeAPITool(ctx context.Context, cwd string, call apiToolCall, log func(string)) (string, error) {
	var args struct {
		Path    string   `json:"path"`
		Content string   `json:"content"`
		Argv    []string `json:"argv"`
	}
	decoder := json.NewDecoder(strings.NewReader(call.Function.Arguments))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil {
		return "", fmt.Errorf("неверные аргументы инструмента: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return "", errors.New("лишние данные в аргументах инструмента")
	}

	switch call.Function.Name {
	case "list_files":
		out, _, err := process.RunProcess(ctx, []string{"git", "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard"}, cwd, "", nil)
		if len(out) > 64<<10 {
			out = out[:64<<10] + "\n[список сокращён]"
		}

		return out, err
	case "read_file", "write_file":
		_, err := safeWorktreePath(cwd, args.Path)
		if err != nil {
			return "", err
		}
		root, err := os.OpenRoot(cwd)
		if err != nil {
			return "", err
		}
		defer root.Close()
		if call.Function.Name == "write_file" {
			if len(args.Content) > 1<<20 {
				return "", errors.New("файл превышает 1 MiB")
			}
			if err := root.MkdirAll(filepath.Dir(args.Path), 0700); err != nil {
				return "", err
			}
			file, err := root.OpenFile(args.Path, os.O_CREATE|os.O_WRONLY|syscall.O_NONBLOCK, 0600)
			if err != nil {
				return "", err
			}
			defer file.Close()
			info, err := file.Stat()
			if err != nil {
				return "", err
			}
			if !info.Mode().IsRegular() {
				return "", errors.New("запись разрешена только в обычные файлы")
			}
			if err := file.Truncate(0); err != nil {
				return "", err
			}
			if _, err := file.WriteString(args.Content); err != nil {
				return "", err
			}

			return "Файл записан: " + args.Path, nil
		}
		file, err := root.OpenFile(args.Path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
		if err != nil {
			return "", err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", errors.New("чтение разрешено только для обычных файлов")
		}
		data, err := io.ReadAll(io.LimitReader(file, (128<<10)+1))
		if len(data) > 128<<10 {
			return "", errors.New("файл превышает 128 KiB; выберите меньший файл")
		}

		return string(data), err
	case "run_check":
		if len(args.Argv) == 0 || len(args.Argv) > 100 {
			return "", errors.New("команда должна содержать от 1 до 100 аргументов")
		}
		if runtime.GOOS != "darwin" {
			return "", errors.New("изолированные API-проверки пока поддерживаются на macOS; используйте CLI-исполнитель для команд на этой ОС")
		}
		temporary, err := os.MkdirTemp("", "flowline-check-")
		if err != nil {
			return "", err
		}
		defer os.RemoveAll(temporary)
		absolute, err := filepath.EvalSymlinks(cwd)
		if err != nil {
			return "", err
		}
		temporary, err = filepath.EvalSymlinks(temporary)
		if err != nil {
			return "", err
		}
		// sandbox-exec uses Scheme string literals; JSON encoding safely quotes
		// backslashes, quotes, and control bytes in paths supplied by the user.
		quotedRoot, _ := json.Marshal(absolute)
		quotedTemp, _ := json.Marshal(temporary)
		gitMarker, _ := json.Marshal(filepath.Join(absolute, ".git"))
		profile := fmt.Sprintf(`(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (subpath %s) (subpath %s) (literal "/dev/null")) (deny file-write* (literal %s))`, quotedRoot, quotedTemp, gitMarker)
		if home, err := os.UserHomeDir(); err == nil {
			for _, sensitive := range []string{".ssh", ".aws", ".codex", ".claude", "Library/Keychains"} {
				quoted, _ := json.Marshal(filepath.Join(home, sensitive))
				profile += fmt.Sprintf(" (deny file-read* (subpath %s))", quoted)
			}
		}
		argv := []string{"/usr/bin/sandbox-exec", "-p", profile, "/usr/bin/env", "-i", "PATH=" + os.Getenv("PATH"), "TMPDIR=" + temporary, "GOCACHE=" + filepath.Join(temporary, "go-cache"), "PYTHONDONTWRITEBYTECODE=1"}
		// The markers distinguish a test returning nonzero from sandbox/launch
		// failure. They are created inside the owned temporary sandbox directory.
		wrapper := "directory=$1; shift; command -v \"$1\" >/dev/null 2>&1 || exit 127; printf started > \"$directory/started\"; \"$@\"; code=$?; printf '%s' \"$code\" > \"$directory/completed\"; exit \"$code\""
		argv = append(argv, "/bin/sh", "-c", wrapper, "flowline-check", temporary)
		argv = append(argv, args.Argv...)
		checkCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if log != nil {
			encoded, _ := json.Marshal(args.Argv)
			log("Проверка: " + process.Redact(string(encoded)) + "\n")
		}
		out, code, err := process.RunProcess(checkCtx, argv, cwd, "", log)
		if len(out) > 64<<10 {
			out = out[:64<<10] + "\n[вывод сокращён]"
		}
		if log != nil {
			log(fmt.Sprintf("Код завершения проверки: %d\n", code))
		}
		if err != nil {
			_, startErr := os.Stat(filepath.Join(temporary, "started"))
			completion, readErr := os.ReadFile(filepath.Join(temporary, "completed"))
			completionCode, parseErr := strconv.Atoi(string(completion))
			result := model.CheckResult{Started: startErr == nil, Completed: readErr == nil && parseErr == nil && completionCode == code, ExitCode: code, FailureKind: "launch", Diagnostics: process.Redact(out)}
			switch {
			case errors.Is(checkCtx.Err(), context.DeadlineExceeded):
				result.FailureKind = "timeout"
			case checkCtx.Err() != nil:
				result.FailureKind = "cancelled"
			case errors.Is(err, process.ErrOutputLimit):
				result.FailureKind = "output_limit"
			case result.Started && result.Completed && code > 0:
				result.FailureKind = "test_failure"
			}
			err = &checkFailure{result: result, err: err}
		}

		return fmt.Sprintf("exit_code=%d\n%s", code, out), err
	default:
		return "", fmt.Errorf("неизвестный инструмент %q", call.Function.Name)
	}
}
