package host

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
)

var relayE2EInfo = []byte("kipivo-relay-e2e-v1")

type RelayDeviceIdentity struct {
	DeviceID       string `json:"deviceId"`
	SignPublicKey  string `json:"signPublicKey"`  // base64url raw Ed25519 pub (32B)
	SignPrivateKey string `json:"signPrivateKey"` // base64url raw Ed25519 priv (64B)
	BoxPublicKey   string `json:"boxPublicKey"`   // base64url raw X25519 pub (32B)
	BoxPrivateKey  string `json:"boxPrivateKey"`  // base64url raw X25519 priv (32B)
}

type RelayPairingPayload struct {
	Version       int    `json:"version"`
	DeviceID      string `json:"deviceId"`
	Role          string `json:"role"`
	RelayURL      string `json:"relayUrl"`
	SignPublicKey string `json:"signPublicKey"`
	BoxPublicKey  string `json:"boxPublicKey"`
	ExpiresAt     int64  `json:"expiresAt"`
	Signature     string `json:"signature"`
}

type SealedRelayEnvelope struct {
	Version            int    `json:"version"`
	SenderDeviceID     string `json:"senderDeviceId"`
	RecipientDeviceID  string `json:"recipientDeviceId"`
	EphemeralPublicKey string `json:"ephemeralPublicKey"`
	Nonce              string `json:"nonce"`
	Ciphertext         string `json:"ciphertext"`
	Signature          string `json:"signature"`
}

func GenerateRelayIdentity(deviceID string) (RelayDeviceIdentity, error) {
	if deviceID == "" {
		var raw [16]byte
		if _, err := rand.Read(raw[:]); err != nil {
			return RelayDeviceIdentity{}, err
		}
		deviceID = base64.RawURLEncoding.EncodeToString(raw[:])
	}
	edPub, edPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return RelayDeviceIdentity{}, err
	}
	boxPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return RelayDeviceIdentity{}, err
	}
	return RelayDeviceIdentity{
		DeviceID:       deviceID,
		SignPublicKey:  base64.RawURLEncoding.EncodeToString(edPub),
		SignPrivateKey: base64.RawURLEncoding.EncodeToString(edPriv),
		BoxPublicKey:   base64.RawURLEncoding.EncodeToString(boxPriv.PublicKey().Bytes()),
		BoxPrivateKey:  base64.RawURLEncoding.EncodeToString(boxPriv.Bytes()),
	}, nil
}

func pairingSignBytes(p RelayPairingPayload) []byte {
	raw, _ := json.Marshal([]any{p.Version, p.DeviceID, p.Role, p.RelayURL, p.SignPublicKey, p.BoxPublicKey, p.ExpiresAt})
	return raw
}

func CreateRelayPairing(id RelayDeviceIdentity, role, relayURL string, ttl time.Duration) (RelayPairingPayload, error) {
	priv, err := base64.RawURLEncoding.DecodeString(id.SignPrivateKey)
	if err != nil || len(priv) != ed25519.PrivateKeySize {
		return RelayPairingPayload{}, errInvalid
	}
	p := RelayPairingPayload{
		Version:       1,
		DeviceID:      id.DeviceID,
		Role:          role,
		RelayURL:      relayURL,
		SignPublicKey: id.SignPublicKey,
		BoxPublicKey:  id.BoxPublicKey,
		ExpiresAt:     time.Now().Add(ttl).UnixMilli(),
	}
	sig := ed25519.Sign(ed25519.PrivateKey(priv), pairingSignBytes(p))
	p.Signature = base64.RawURLEncoding.EncodeToString(sig)
	return p, nil
}

func VerifyRelayPairing(p RelayPairingPayload, nowMs int64) bool {
	if p.Version != 1 || p.ExpiresAt <= nowMs {
		return false
	}
	pub, err := base64.RawURLEncoding.DecodeString(p.SignPublicKey)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(p.Signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(ed25519.PublicKey(pub), pairingSignBytes(p), sig)
}

func envelopeSignBytes(e SealedRelayEnvelope) []byte {
	raw, _ := json.Marshal([]any{e.Version, e.SenderDeviceID, e.RecipientDeviceID, e.EphemeralPublicKey, e.Nonce, e.Ciphertext})
	return raw
}

func SealRelayEnvelope(sender RelayDeviceIdentity, recipientDeviceID, recipientBoxPub string, plaintext []byte) (SealedRelayEnvelope, error) {
	recipBytes, err := base64.RawURLEncoding.DecodeString(recipientBoxPub)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	recipKey, err := ecdh.X25519().NewPublicKey(recipBytes)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	ephPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	shared, err := ephPriv.ECDH(recipKey)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	key, err := hkdf.Key(sha256.New, shared, nil, string(relayE2EInfo), 32)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return SealedRelayEnvelope{}, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return SealedRelayEnvelope{}, err
	}
	aad := []byte(sender.DeviceID + ":" + recipientDeviceID)
	ct := gcm.Seal(nil, nonce, plaintext, aad)
	env := SealedRelayEnvelope{
		Version:            1,
		SenderDeviceID:     sender.DeviceID,
		RecipientDeviceID:  recipientDeviceID,
		EphemeralPublicKey: base64.RawURLEncoding.EncodeToString(ephPriv.PublicKey().Bytes()),
		Nonce:              base64.RawURLEncoding.EncodeToString(nonce),
		Ciphertext:         base64.RawURLEncoding.EncodeToString(ct),
	}
	priv, err := base64.RawURLEncoding.DecodeString(sender.SignPrivateKey)
	if err != nil || len(priv) != ed25519.PrivateKeySize {
		return SealedRelayEnvelope{}, errInvalid
	}
	sig := ed25519.Sign(ed25519.PrivateKey(priv), envelopeSignBytes(env))
	env.Signature = base64.RawURLEncoding.EncodeToString(sig)
	return env, nil
}

func OpenRelayEnvelope(recipient RelayDeviceIdentity, senderSignPub string, env SealedRelayEnvelope) ([]byte, error) {
	if env.Version != 1 || env.RecipientDeviceID != recipient.DeviceID {
		return nil, errors.New("invalid envelope recipient or version")
	}
	pub, err := base64.RawURLEncoding.DecodeString(senderSignPub)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return nil, errInvalid
	}
	sig, err := base64.RawURLEncoding.DecodeString(env.Signature)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(pub), envelopeSignBytes(env), sig) {
		return nil, errors.New("signature verification failed")
	}
	ephBytes, err := base64.RawURLEncoding.DecodeString(env.EphemeralPublicKey)
	if err != nil {
		return nil, err
	}
	ephKey, err := ecdh.X25519().NewPublicKey(ephBytes)
	if err != nil {
		return nil, err
	}
	boxPrivBytes, err := base64.RawURLEncoding.DecodeString(recipient.BoxPrivateKey)
	if err != nil {
		return nil, err
	}
	boxPriv, err := ecdh.X25519().NewPrivateKey(boxPrivBytes)
	if err != nil {
		return nil, err
	}
	shared, err := boxPriv.ECDH(ephKey)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, shared, nil, string(relayE2EInfo), 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce, err := base64.RawURLEncoding.DecodeString(env.Nonce)
	if err != nil {
		return nil, err
	}
	ct, err := base64.RawURLEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		return nil, err
	}
	aad := []byte(env.SenderDeviceID + ":" + env.RecipientDeviceID)
	return gcm.Open(nil, nonce, ct, aad)
}
