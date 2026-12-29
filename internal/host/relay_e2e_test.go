package host

import (
	"testing"
	"time"
)

func TestRelayE2EPairingAndSealedEnvelope(t *testing.T) {
	runner, err := GenerateRelayIdentity("runner-1")
	if err != nil {
		t.Fatal(err)
	}
	phone, err := GenerateRelayIdentity("phone-1")
	if err != nil {
		t.Fatal(err)
	}
	other, err := GenerateRelayIdentity("other-2")
	if err != nil {
		t.Fatal(err)
	}

	pairing, err := CreateRelayPairing(runner, "runner", "wss://relay.kipivo.com", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyRelayPairing(pairing, time.Now().UnixMilli()) {
		t.Fatal("expected valid pairing payload")
	}
	if VerifyRelayPairing(pairing, pairing.ExpiresAt+1) {
		t.Fatal("expected expired pairing payload to fail")
	}
	tampered := pairing
	tampered.RelayURL = "wss://evil.example"
	if VerifyRelayPairing(tampered, time.Now().UnixMilli()) {
		t.Fatal("expected tampered pairing payload to fail")
	}

	plain := []byte(`{"type":"turn","text":"run tests"}`)
	env, err := SealRelayEnvelope(phone, runner.DeviceID, runner.BoxPublicKey, plain)
	if err != nil {
		t.Fatal(err)
	}
	got, err := OpenRelayEnvelope(runner, phone.SignPublicKey, env)
	if err != nil || string(got) != string(plain) {
		t.Fatalf("unexpected opened envelope: err=%v got=%q", err, got)
	}
	if _, err := OpenRelayEnvelope(other, phone.SignPublicKey, env); err == nil {
		t.Fatal("expected wrong recipient to fail")
	}
	badEnv := env
	badEnv.Ciphertext = env.Ciphertext[:len(env.Ciphertext)-2] + "AA"
	if _, err := OpenRelayEnvelope(runner, phone.SignPublicKey, badEnv); err == nil {
		t.Fatal("expected tampered ciphertext to fail")
	}
}
