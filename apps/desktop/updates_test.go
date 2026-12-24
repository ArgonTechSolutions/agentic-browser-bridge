package main

import (
	"strings"
	"testing"
)

func TestDesktopReleaseChannel(t *testing.T) {
	const data = `[
 {"tag_name":"v0.1.0-alpha.99"},
 {"tag_name":"desktop-v0.1.0-alpha.10","assets":[{"name":"BrowserBridge-Setup-alpha10-x64.exe","state":"uploaded"},{"name":"SHA256SUMS","state":"uploaded"}]},
 {"tag_name":"desktop-v0.1.0-alpha.11","draft":true,"assets":[{"name":"BrowserBridge-Setup-alpha11-x64.exe","state":"uploaded"},{"name":"SHA256SUMS","state":"uploaded"}]},
 {"tag_name":"desktop-v0.1.0-alpha.9","assets":[{"name":"browser-bridge-0.1.0alpha9-1-x86_64.pkg.tar.zst","state":"uploaded"},{"name":"SHA256SUMS","state":"uploaded"}]},
 {"tag_name":"desktop-v0.1.0-alpha.12","assets":[{"name":"BrowserBridge-Setup-alpha12-x64.exe","state":"uploaded"}]}
 ]`
	for platform, want := range map[string]int{"windows": 10, "linux": 9} {
		got, err := newestDesktop(strings.NewReader(data), platform)
		if err != nil || got != want {
			t.Fatalf("%s: got %d, %v", platform, got, err)
		}
	}
	for _, bad := range []string{"[]", "not JSON", strings.ReplaceAll(data, "uploaded", "starter")} {
		if _, err := newestDesktop(strings.NewReader(bad), "windows"); err == nil {
			t.Fatal("accepted incomplete release")
		}
	}
}
