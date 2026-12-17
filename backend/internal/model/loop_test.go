package model

import "testing"

func TestDraftLoopShapeAndReservedInputs(t *testing.T) {
	valid := LoopConfig{StartNodeID: "developer", EndNodeID: "tester", VerdictOutputID: "verdict", FeedbackOutputID: "feedback", MaxIterations: 3}
	p := Pipeline{ID: "pipeline", Name: "Draft", Loop: &valid}
	if err := ValidateDraft(p); err != nil {
		t.Fatalf("unresolved draft loop must save: %v", err)
	}

	for _, edit := range []func(*LoopConfig){
		func(l *LoopConfig) { l.MaxIterations = 0 },
		func(l *LoopConfig) { l.MaxIterations = 11 },
		func(l *LoopConfig) { l.StartNodeID = l.EndNodeID },
		func(l *LoopConfig) { l.VerdictOutputID = l.FeedbackOutputID },
		func(l *LoopConfig) { l.FeedbackOutputID = "../bad" },
	} {
		changed := valid
		edit(&changed)
		p.Loop = &changed
		if err := ValidateDraft(p); err == nil {
			t.Fatalf("invalid loop accepted: %+v", changed)
		}
	}

	for _, name := range []string{"loop_iteration", "loop_feedback"} {
		if !IsBuiltinToken(name) {
			t.Fatalf("loop input %q is not reserved", name)
		}
	}
}
