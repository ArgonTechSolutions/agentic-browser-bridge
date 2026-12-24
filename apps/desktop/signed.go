package main

import (
	"archive/zip"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Set at build time from a locally trusted SPKI, never from the release feed.
//
//go:embed release.pub
var signingKey []byte

func releaseKey() ed25519.PublicKey {
	block, _ := pem.Decode(signingKey)
	if block == nil || block.Type != "PUBLIC KEY" {
		return nil
	}
	k, _ := x509.ParsePKIXPublicKey(block.Bytes)
	pub, _ := k.(ed25519.PublicKey)
	return pub
}

type assetDigest struct {
	Size   int64
	SHA256 string
}
type manifest struct {
	Schema       int
	Product, Tag string
	Expires      int64
	Files        map[string]assetDigest
}

const payload = "desktop-" + runtime.GOOS + "-" + runtime.GOARCH + ".zip"

var invalidUpdate = errors.New("invalid desktop update")

func verified(key ed25519.PublicKey, body, sig []byte, n int, now time.Time) (assetDigest, error) {
	var m manifest
	if len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, body, sig) ||
		json.Unmarshal(body, &m) != nil || m.Schema != 1 || m.Product != repo || m.Tag != desktopTag+strconv.Itoa(n) ||
		m.Expires <= now.Unix() {
		return assetDigest{}, invalidUpdate
	}
	a := m.Files[payload]
	if a.Size <= 0 || a.Size > 128<<20 || len(a.SHA256) != 64 {
		return assetDigest{}, invalidUpdate
	}
	return a, nil
}

func githubRedirect(req *http.Request, via []*http.Request) error {
	if len(via) < 4 && req.URL.Scheme == "https" && req.URL.User == nil {
		switch req.URL.Host {
		case "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com":
			return nil
		}
	}
	return invalidUpdate
}

func download(url string, dst io.Writer, limit int64) error {
	client := http.Client{Timeout: 3 * time.Minute, CheckRedirect: githubRedirect}
	res, err := client.Get(url)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.ContentLength > limit {
		return invalidUpdate
	}
	n, err := io.Copy(dst, io.LimitReader(res.Body, limit+1))
	if err != nil || n > limit {
		return invalidUpdate
	}
	return nil
}

func versionPath(root string, n int) string { return filepath.Join(root, strconv.Itoa(n)) }

type fetchAsset func(string, io.Writer, int64) error

func stage(root string, n int, key ed25519.PublicKey, fetch fetchAsset) error {
	if n <= desktopAlpha || n <= readVersion(root, "highest") {
		return invalidUpdate
	}
	dir, err := os.MkdirTemp(root, ".download-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	base := "https://github.com/" + repo + "/releases/download/" + desktopTag + strconv.Itoa(n) + "/"
	for _, name := range []string{"manifest.json", "manifest.sig", payload} {
		limit := int64(16384)
		if name == payload {
			a, err := metadata(dir, n, key, time.Now())
			if err != nil {
				return err
			}
			limit = a.Size
		}
		f, err := os.OpenFile(filepath.Join(dir, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		err = fetch(base+name, f, limit)
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	f, err := checkedArchive(dir, n, key, time.Now())
	if err != nil {
		return err
	}
	f.Close()
	target := versionPath(root, n)
	// A user may have quit while waiting for idle on a previous run.
	if _, err = os.Stat(target); err == nil {
		if err = os.RemoveAll(target); err != nil {
			return err
		}
	}
	return os.Rename(dir, target)
}

func metadata(dir string, n int, key ed25519.PublicKey, now time.Time) (assetDigest, error) {
	body, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return assetDigest{}, err
	}
	sig, err := os.ReadFile(filepath.Join(dir, "manifest.sig"))
	if err != nil {
		return assetDigest{}, err
	}
	return verified(key, body, sig, n, now)
}

func checkedArchive(dir string, n int, key ed25519.PublicKey, now time.Time) (*os.File, error) {
	a, err := metadata(dir, n, key, now)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(filepath.Join(dir, payload))
	if err != nil {
		return nil, err
	}
	h := sha256.New()
	size, err := io.Copy(h, io.LimitReader(f, a.Size+1))
	if err != nil || size != a.Size || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		f.Close()
		return nil, invalidUpdate
	}
	return f, nil
}

func trayName() string {
	if runtime.GOOS == "windows" {
		return "BrowserBridge.exe"
	}
	return "browser-bridge"
}

func unpack(f *os.File, dir string) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	z, err := zip.NewReader(f, info.Size())
	if err != nil || len(z.File) > 10000 {
		return invalidUpdate
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	remaining := int64(384 << 20)
	seen := map[string]bool{}
	for _, entry := range z.File {
		name := entry.Name
		path := filepath.FromSlash(name)
		if name == ".ready" || !entry.Mode().IsRegular() || !filepath.IsLocal(path) || strings.ContainsAny(name, "\\:") || filepath.ToSlash(filepath.Clean(path)) != name || entry.UncompressedSize64 > uint64(remaining) {
			return invalidUpdate
		}
		if err = root.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		mode := os.FileMode(0600)
		if name == trayName() || name == "node.exe" {
			mode = 0700
		}
		r, err := entry.Open()
		if err != nil {
			return err
		}
		out, err := root.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
		if err != nil {
			r.Close()
			return err
		}
		size, err := io.Copy(out, io.LimitReader(r, remaining+1))
		r.Close()
		closeErr := out.Close()
		remaining -= size
		if err != nil || closeErr != nil || remaining < 0 || uint64(size) != entry.UncompressedSize64 {
			return invalidUpdate
		}
		seen[name] = true
	}
	if !seen[trayName()] || !seen["apps/desktop/worker.mjs"] || (runtime.GOOS == "windows" && !seen["node.exe"]) {
		return fmt.Errorf("incomplete desktop bundle")
	}
	return nil
}
