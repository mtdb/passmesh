package main

import (
	"strings"

	"rsc.io/qr"
)

// qrQuietZone is the light border, in modules, that scanners need.
const qrQuietZone = 2

// qrText draws text as a QR code for a terminal, two modules per character
// cell. Light modules are blocks, which suits dark terminals; the app also
// scans the inverted code of light terminals.
func qrText(text string) (string, error) {
	code, err := qr.Encode(text, qr.L)
	if err != nil {
		return "", err
	}
	size := code.Size + 2*qrQuietZone
	light := func(x, y int) bool {
		return y < size && !code.Black(x-qrQuietZone, y-qrQuietZone)
	}
	var out strings.Builder
	for y := 0; y < size; y += 2 {
		for x := range size {
			top, bottom := light(x, y), light(x, y+1)
			switch {
			case top && bottom:
				out.WriteString("█")
			case top:
				out.WriteString("▀")
			case bottom:
				out.WriteString("▄")
			default:
				out.WriteString(" ")
			}
		}
		out.WriteString("\n")
	}
	return out.String(), nil
}
