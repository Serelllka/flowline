package auth

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"time"
)

var errIdentity = errors.New("не удалось подтвердить личность аккаунта ChatGPT")

type identity struct {
	Iss, Sub, Nonce, Email, Azp string
	Aud                         json.RawMessage
	Exp                         int64
}

func (id *identity) matches(client string) bool {
	if id.Azp != "" && id.Azp != client {
		return false
	}
	var single string
	if json.Unmarshal(id.Aud, &single) == nil {
		return single == client
	}
	var list []string
	return json.Unmarshal(id.Aud, &list) == nil && slices.Contains(list, client) && (len(list) == 1 || id.Azp == client)
}

func (m *Manager) verify(ctx context.Context, raw, client, nonce string) (*identity, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return nil, errIdentity
	}
	decode := base64.RawURLEncoding.DecodeString
	head, err := decode(parts[0])
	var h struct{ Alg, Kid string }
	if err != nil || json.Unmarshal(head, &h) != nil || h.Alg != "RS256" || h.Kid == "" {
		return nil, errIdentity
	}
	sig, err := decode(parts[2])
	if err != nil {
		return nil, errIdentity
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))

	key, err := m.key(ctx, h.Kid)
	if err != nil {
		return nil, err
	}
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, digest[:], sig) != nil {
		return nil, errIdentity
	}

	data, err := decode(parts[1])
	var id identity
	if err != nil || json.Unmarshal(data, &id) != nil || id.Iss != issuer || id.Sub == "" || !id.matches(client) || id.Exp <= time.Now().Unix() || id.Nonce != nonce {
		return nil, errIdentity
	}
	return &id, nil
}

func (m *Manager) key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", issuer+"/.well-known/jwks.json", nil)
	if err != nil {
		return nil, errProvider
	}
	resp, err := m.http.Do(req)
	if err != nil {
		return nil, errProvider
	}
	defer resp.Body.Close()
	var jwks struct {
		Keys []struct{ Kid, Use, Alg, Kty, N, E string }
	}
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&jwks) != nil {
		return nil, errProvider
	}

	for _, k := range jwks.Keys {
		if k.Kid != kid || k.Kty != "RSA" || (k.Alg != "" && k.Alg != "RS256") || (k.Use != "" && k.Use != "sig") {
			continue
		}
		n, nErr := base64.RawURLEncoding.DecodeString(k.N)
		e, eErr := base64.RawURLEncoding.DecodeString(k.E)
		if nErr != nil || eErr != nil || len(e) > 4 || len(n) < 256 || len(n) > 1024 {
			continue
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}, nil
	}

	return nil, errIdentity
}
