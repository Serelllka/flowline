package model

import "errors"

func (l LoopConfig) Validate() error {
	if !ValidID(l.StartNodeID) || !ValidID(l.EndNodeID) || !ValidID(l.VerdictOutputID) || !ValidID(l.FeedbackOutputID) {
		return errors.New("цикл: некорректные ID блоков или результатов")
	}

	if l.StartNodeID == l.EndNodeID || l.VerdictOutputID == l.FeedbackOutputID {
		return errors.New("цикл: выберите разные блоки и разные результаты для вердикта и замечаний")
	}

	if l.MaxIterations < 1 || l.MaxIterations > 10 {
		return errors.New("цикл: число попыток должно быть от 1 до 10")
	}

	return nil
}
