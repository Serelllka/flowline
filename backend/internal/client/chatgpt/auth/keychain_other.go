//go:build !darwin || !cgo

package auth

func systemVault() vault { return nil }
