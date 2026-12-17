package artifact

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"flowline/internal/cli/process"
	"flowline/internal/model"
	"flowline/internal/repository/worktreefile"
)

const maxContentBytes = 1 << 20

// Capture prepares publications without touching storage. The engine commits
// these versions, the attempt outcome and its checkpoint in one transaction.
func Capture(ctx context.Context, run model.Run, node model.Node, state model.NodeRun) ([]model.ArtifactPublication, error) {
	publications := make([]model.ArtifactPublication, 0, len(node.ArtifactOutputs))
	for _, declaration := range node.ArtifactOutputs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		target := run.ArtifactTargets[node.ID+"/"+declaration.ID]
		if !model.ValidID(target) || !model.ValidID(state.AttemptID) {
			return nil, errors.New("артефакт не имеет сохранённой цели или попытки")
		}

		var content string
		if declaration.OutputID != "" && declaration.Path == "" {
			found := false
			for _, output := range node.Outputs {
				if output.ID == declaration.OutputID {
					content, found = state.Outputs[output.Name]
					break
				}
			}
			if !found {
				return nil, fmt.Errorf("артефакт %q: источник результата недоступен", declaration.Name)
			}
		} else if declaration.Path != "" && declaration.OutputID == "" {
			data, err := worktreefile.Read(state.Worktree, declaration.Path, maxContentBytes)
			if err != nil {
				return nil, fmt.Errorf("артефакт %q: %w", declaration.Name, err)
			}
			content = string(data)
		} else {
			return nil, errors.New("артефакту нужен ровно один источник: выход или файл")
		}

		if err := ValidateContent(declaration.Kind, content); err != nil {
			return nil, fmt.Errorf("артефакт %q: %w", declaration.Name, err)
		}
		digest := sha256.Sum256([]byte(content))
		publications = append(publications, model.ArtifactPublication{Version: model.ArtifactVersion{
			ID: model.NewID(), ArtifactID: target, RepositoryID: run.Context.Repository.ID,
			Content: content, SHA256: hex.EncodeToString(digest[:]), ByteLength: int64(len(content)),
			CreatedAt: time.Now().UTC().Format(time.RFC3339Nano),
			Origin:    model.ArtifactOrigin{Kind: "block", RunID: run.ID, NodeID: node.ID, AttemptID: state.AttemptID, DeclarationID: declaration.ID},
		}})
	}

	return publications, nil
}

// ValidateContent does not silently rewrite documents. Recognized credentials
// must be removed by the author before a version can become a reusable artifact.
func ValidateContent(kind, content string) error {
	if len(content) > maxContentBytes {
		return errors.New("артефакт превышает 1 MiB")
	}
	if !utf8.ValidString(content) || strings.ContainsRune(content, '\x00') {
		return errors.New("артефакт должен содержать текст UTF-8 без нулевых символов")
	}
	if kind != "text" && kind != "markdown" && kind != "json" {
		return errors.New("неизвестный тип артефакта")
	}
	if kind == "json" && !json.Valid([]byte(content)) {
		return errors.New("артефакт содержит некорректный JSON")
	}
	if process.Redact(content) != content {
		return errors.New("артефакт содержит распознанные секреты; удалите их перед сохранением")
	}

	return nil
}
