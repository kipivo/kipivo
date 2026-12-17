package main

import "kipivo.local/kipivo/internal/apperr"

// Validate the entire operation before selecting a handler. In particular, a
// request containing two mutations must never execute just the first one.
func exactlyOne(present ...bool) bool {
	found := false
	for _, ok := range present {
		if ok && found {
			return false
		}
		found = found || ok
	}
	return found
}

func invalidOperation() error {
	return apperr.New(apperr.CodeUnsupportedCapability, "bridge.invalid_operation")
}

// Result pointers preserve successful zero values while omitting unrelated keys.
func resultOf[T any](value T, err error) (*T, error) {
	if err != nil {
		return nil, err
	}
	return &value, nil
}
