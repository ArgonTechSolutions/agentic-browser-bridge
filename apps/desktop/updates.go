package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/energye/systray"
)

const desktopAlpha = 8
const repo = "ArgonTechSolutions/agentic-browser-bridge"
const desktopTag = "desktop-v0.1.0-alpha."

type release struct {
	Tag    string `json:"tag_name"`
	Draft  bool   `json:"draft"`
	Assets []struct {
		Name  string `json:"name"`
		State string `json:"state"`
	} `json:"assets"`
}

// Desktop previews share a repository with independent container releases.
// Construct links locally. Never execute downloaded assets or API-supplied URLs.
func newestDesktop(r io.Reader, platform string) (int, error) {
	var list []release
	if err := json.NewDecoder(io.LimitReader(r, 4<<20)).Decode(&list); err != nil {
		return 0, err
	}
	latest := 0
	for _, v := range list {
		if v.Draft || !strings.HasPrefix(v.Tag, desktopTag) {
			continue
		}
		raw := strings.TrimPrefix(v.Tag, desktopTag)
		n, err := strconv.Atoi(raw)
		if err != nil || strconv.Itoa(n) != raw || n <= latest {
			continue
		}
		asset := fmt.Sprintf("browser-bridge-0.1.0alpha%d-1-x86_64.pkg.tar.zst", n)
		if platform == "windows" {
			asset = fmt.Sprintf("BrowserBridge-Setup-alpha%d-x64.exe", n)
		}
		found, checks := false, false
		for _, a := range v.Assets {
			if a.State != "uploaded" {
				continue
			}
			found = found || a.Name == asset
			checks = checks || a.Name == "SHA256SUMS"
		}
		if found && checks {
			latest = n
		}
	}
	if latest == 0 {
		return 0, fmt.Errorf("no complete desktop release")
	}
	return latest, nil
}

func checkDesktop() (int, error) {
	client := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequest("GET", "https://api.github.com/repos/"+repo+"/releases?per_page=30", nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "BrowserBridge-Desktop")
	res, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("GitHub: %s", res.Status)
	}
	return newestDesktop(res.Body, runtime.GOOS)
}

func updateMenu(dir string) {
	label := fmt.Sprintf("Actualizaciones · alpha%d", desktopAlpha)
	menu := systray.AddMenuItem(label, "")
	check := menu.AddSubMenuItem("Buscar en GitHub", "")
	open := menu.AddSubMenuItem("Ver versiones en GitHub", "")
	pref := filepath.Join(dir, "check-updates")
	_, err := os.Stat(pref)
	auto := menu.AddSubMenuItemCheckbox("Consultar a diario", "", err == nil)
	actions := make(chan string, 4)
	bind := func(item *systray.MenuItem, action string) {
		item.Click(func() {
			select {
			case actions <- action:
			default:
			}
		})
	}
	bind(check, "check")
	bind(open, "open")
	bind(auto, "toggle")
	go func() {
		enabled := err == nil
		latest := 0
		timer := time.NewTicker(24 * time.Hour)
		defer timer.Stop()
		if enabled {
			select {
			case actions <- "check":
			default:
			}
		}
		result := make(chan int, 1)
		busy := false
		for {
			select {
			case <-timer.C:
				if enabled {
					select {
					case actions <- "check":
					default:
					}
				}
			case action := <-actions:
				switch action {
				case "toggle":
					if enabled {
						if e := os.Remove(pref); e != nil && !os.IsNotExist(e) {
							check.SetTitle("No se pudo guardar la preferencia")
							continue
						}
						auto.Uncheck()
					} else {
						if os.WriteFile(pref, []byte("daily"), 0600) != nil {
							check.SetTitle("No se pudo guardar la preferencia")
							continue
						}
						auto.Check()
						select {
						case actions <- "check":
						default:
						}
					}
					enabled = !enabled
				case "check":
					if busy {
						continue
					}
					busy = true
					check.SetTitle("Consultando GitHub…")
					go func() { n, _ := checkDesktop(); result <- n }()
				case "open":
					url := "https://github.com/" + repo + "/releases"
					if latest > desktopAlpha {
						url += "/tag/" + desktopTag + strconv.Itoa(latest)
					}
					cmd := exec.Command("xdg-open", url)
					if runtime.GOOS == "windows" {
						cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url)
					}
					go func() {
						if cmd.Run() != nil {
							open.SetTitle("Error al abrir GitHub · reintentar")
						}
					}()
				}
			case n := <-result:
				busy = false
				if n == 0 {
					check.SetTitle("No se pudo consultar · reintentar")
					continue
				}
				latest = n
				if n > desktopAlpha {
					menu.SetTitle(fmt.Sprintf("Nueva versión · alpha%d", n))
					open.SetTitle(fmt.Sprintf("Descargar alpha%d en GitHub", n))
					check.SetTitle("Volver a buscar")
				} else {
					menu.SetTitle(label)
					open.SetTitle("Ver versiones en GitHub")
					check.SetTitle("Al día · volver a buscar")
				}
			}
		}
	}()
}
