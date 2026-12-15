// Package otp computes time-based one-time passwords (RFC 6238) from the value
// of an entry's otp field: a base32 seed or an otpauth://totp/ URI.
package otp

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base32"
	"encoding/binary"
	"errors"
	"fmt"
	"hash"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Field is the name of the field whose value is shown as a code.
const Field = "otp"

// ErrInvalid never includes the value, which is secret.
var ErrInvalid = errors.New("the otp field is not a base32 seed or an otpauth://totp/ URI")

var algorithms = map[string]func() hash.Hash{"SHA1": sha1.New, "SHA256": sha256.New, "SHA512": sha512.New}

// params are the settings of one seed. The defaults are those of oathtool.
type params struct {
	secret []byte
	hash   func() hash.Hash
	digits int
	period int64
}

// Code returns the code for value at time now.
func Code(value string, now time.Time) (string, error) {
	p, err := parse(value)
	if err != nil {
		return "", err
	}
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(now.Unix()/p.period))
	mac := hmac.New(p.hash, p.secret)
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	number := binary.BigEndian.Uint32(sum[offset:]) & 0x7fffffff
	modulus := uint32(1)
	for range p.digits {
		modulus *= 10
	}
	return fmt.Sprintf("%0*d", p.digits, number%modulus), nil
}

// Period returns how many seconds each code of value is valid.
func Period(value string) (int64, error) {
	p, err := parse(value)
	return p.period, err
}

func parse(value string) (params, error) {
	p := params{hash: sha1.New, digits: 6, period: 30}
	seed := value
	if strings.HasPrefix(strings.ToLower(value), "otpauth://") {
		var err error
		if seed, err = p.readURI(value); err != nil {
			return p, err
		}
	}
	seed = strings.TrimRight(strings.ToUpper(strings.ReplaceAll(seed, " ", "")), "=")
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(seed)
	if err != nil || len(secret) == 0 {
		return p, ErrInvalid
	}
	p.secret = secret
	return p, nil
}

// readURI reads the settings of an otpauth://totp/ URI and returns its seed.
func (p *params) readURI(value string) (string, error) {
	uri, err := url.Parse(value)
	if err != nil || !strings.EqualFold(uri.Host, "totp") {
		return "", ErrInvalid
	}
	query := uri.Query()
	if name := query.Get("algorithm"); name != "" {
		if p.hash = algorithms[strings.ToUpper(name)]; p.hash == nil {
			return "", ErrInvalid
		}
	}
	if p.digits, err = number(query.Get("digits"), 6, 6, 8); err != nil {
		return "", err
	}
	period, err := number(query.Get("period"), 30, 1, 3600)
	p.period = int64(period)
	return query.Get("secret"), err
}

// number reads an optional whole number between low and high.
func number(text string, fallback, low, high int) (int, error) {
	if text == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(text)
	if err != nil || n < low || n > high {
		return 0, ErrInvalid
	}
	return n, nil
}
