package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"
)

func fixture(t *testing.T, n int, exe string) (ed25519.PublicKey, map[string][]byte) {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for name, data := range map[string]string{trayName(): exe, "apps/desktop/worker.mjs": "worker", "node.exe": "node"} {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.WriteString(w, data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	a := assetDigest{int64(buf.Len()), fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))}
	m := manifest{1, repo, desktopTag + strconv.Itoa(n), time.Now().Add(time.Hour).Unix(), map[string]assetDigest{payload: a}}
	body, _ := json.Marshal(m)
	key := ed25519.NewKeyFromSeed(make([]byte, 32))
	return key.Public().(ed25519.PublicKey), map[string][]byte{payload: buf.Bytes(), "manifest.json": body, "manifest.sig": ed25519.Sign(key, body)}
}

func fetchFixture(files map[string][]byte) fetchAsset {
	return func(url string, w io.Writer, limit int64) error {
		b := files[filepath.Base(url)]
		if int64(len(b)) > limit {
			return invalidUpdate
		}
		_, err := w.Write(b)
		return err
	}
}

func TestSignedRelease(t *testing.T) {
	root := t.TempDir()
	const n = desktopAlpha + 1
	key, files := fixture(t, n, "tray")
	body, sig := files["manifest.json"], files["manifest.sig"]
	if _, err := verified(key, body, sig, n, time.Now().Add(2*time.Hour)); err == nil {
		t.Fatal("expired")
	}
	if _, err := verified(key, body, sig, n+1, time.Now()); err == nil {
		t.Fatal("wrong version")
	}
	if err := stage(root, n, nil, fetchFixture(files)); err == nil {
		t.Fatal("missing pin")
	}
	for name, b := range files {
		b[0] ^= 1
		if err := stage(root, n, key, fetchFixture(files)); err == nil {
			t.Fatal("tampered", name)
		}
		b[0] ^= 1
	}
	if err := stage(root, n, key, fetchFixture(files)); err != nil {
		t.Fatal(err)
	}
	if err := writeVersion(root, "highest", n); err != nil {
		t.Fatal(err)
	}
	if err := stage(root, n, key, fetchFixture(files)); err == nil {
		t.Fatal("replay")
	}
	if err := os.WriteFile(filepath.Join(versionPath(root, n), payload), []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := checkedArchive(versionPath(root, n), n, key, time.Unix(0, 0)); err == nil {
		t.Fatal("cached archive changed")
	}
}

func TestLauncherSwitch(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("shell fixture")
	}
	for _, success := range []bool{true, false} {
		root := t.TempDir()
		n := desktopAlpha + 1
		base := filepath.Join(root, "base")
		if err := os.WriteFile(base, []byte("#!/bin/sh\nif [ -e \"$0.started\" ]; then touch \"$0.returned\"; exit 0; fi\ntouch \"$0.started\"; exit 42\n"), 0700); err != nil {
			t.Fatal(err)
		}
		script := "#!/bin/sh\nexit 1\n"
		if success {
			script = "#!/bin/sh\ntouch \"$2\"; sleep 0.5\n"
		}
		key, files := fixture(t, n, script)
		der, _ := x509.MarshalPKIXPublicKey(key)
		old := signingKey
		signingKey = pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})
		defer func() { signingKey = old }()
		if err := stage(root, n, key, fetchFixture(files)); err != nil {
			t.Fatal(err)
		}
		if err := writeVersion(root, "pending", n); err != nil {
			t.Fatal(err)
		}
		supervise(root, base, nil)
		_, err := os.Stat(base + ".returned")
		if (err == nil) == success || (readVersion(root, "active") == n) != success || readVersion(root, "highest") != n {
			t.Fatal("wrong activation or rollback", success)
		}
	}
}

func TestArchiveContainment(t *testing.T) {
	for _, bad := range []string{"../escape", "/escape", "a/../escape", "a\\escape", "C:escape", "link", "duplicate"} {
		dir := t.TempDir()
		f, err := os.CreateTemp(t.TempDir(), "zip")
		if err != nil {
			t.Fatal(err)
		}
		z := zip.NewWriter(f)
		for _, name := range []string{trayName(), "apps/desktop/worker.mjs", "node.exe", "duplicate", bad} {
			h := &zip.FileHeader{Name: name}
			if name == "link" {
				h.SetMode(os.ModeSymlink | 0777)
			}
			if _, err = z.CreateHeader(h); err != nil {
				t.Fatal(err)
			}
		}
		if err = z.Close(); err != nil {
			t.Fatal(err)
		}
		if unpack(f, dir) == nil {
			t.Fatal("accepted", bad)
		}
		f.Close()
	}
}

func TestIdleAndRedirects(t *testing.T) {
	ch := make(chan int)
	var retry <-chan time.Time
	var p pool
	if upgradeWhenIdle(ch, &p, false, &retry) != nil {
		t.Fatal("busy primary")
	}
	p.slots[0] = &slot{done: make(chan struct{})}
	if upgradeWhenIdle(ch, &p, true, &retry) != nil || retry == nil {
		t.Fatal("active thread")
	}
	close(p.slots[0].done)
	if upgradeWhenIdle(ch, &p, true, &retry) == nil {
		t.Fatal("finished thread")
	}
	for _, url := range []string{"http://github.com/", "https://github.com.example.org/", "https://github.com@evil.test/"} {
		req, _ := http.NewRequest("GET", url, nil)
		if githubRedirect(req, nil) == nil {
			t.Fatal(url)
		}
	}
}

func TestEmbeddedKey(t *testing.T) {
	if len(releaseKey()) != ed25519.PublicKeySize {
		t.Fatal("missing Ed25519 release key")
	}
}
