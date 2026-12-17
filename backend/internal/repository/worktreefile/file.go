package worktreefile

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// Path applies the shared file policy for artifacts and API tools. Callers must
// still open through os.Root and verify the resulting descriptor is regular.
func Path(root, relative string) (string, error) {
	if relative == "" || filepath.IsAbs(relative) || strings.ContainsRune(relative, '\x00') {
		return "", errors.New("нужен относительный путь внутри рабочего дерева")
	}
	clean := filepath.Clean(relative)
	for _, component := range strings.Split(relative, string(filepath.Separator)) {
		if component == ".." {
			return "", errors.New("путь не должен содержать родительские переходы")
		}
	}
	if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", errors.New("путь выходит за рабочее дерево")
	}
	for _, part := range strings.Split(clean, string(filepath.Separator)) {
		lower := strings.ToLower(part)
		if lower == ".git" || lower == ".ssh" || lower == ".aws" || strings.HasPrefix(lower, ".env") || lower == "credentials" || lower == "id_rsa" || strings.HasSuffix(lower, ".pem") {
			return "", errors.New("служебные файлы Git и файлы секретов недоступны")
		}
	}

	base, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	ancestor := base
	for _, component := range strings.Split(clean, string(filepath.Separator)) {
		ancestor = filepath.Join(ancestor, component)
		info, err := os.Lstat(ancestor)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("символические ссылки недоступны")
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return "", errors.New("доступны только обычные файлы и каталоги")
		}
	}

	return filepath.Join(base, clean), nil
}

func Read(rootPath, relative string, limit int64) ([]byte, error) {
	if _, err := Path(rootPath, relative); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	file, err := root.OpenFile(filepath.Clean(relative), os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("чтение разрешено только для обычных файлов")
	}
	if _, err := Path(rootPath, relative); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("файл превышает допустимый размер")
	}

	return data, nil
}
