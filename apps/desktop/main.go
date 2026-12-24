package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/energye/systray"
)

func icon() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 32, 32))
	for y := 1; y < 31; y++ {
		for x := 1; x < 31; x++ {
			if (x < 4 || x > 27) && (y < 4 || y > 27) {
				continue
			}
			c := color.RGBA{21, 45, 76, 255}
			if x >= 5 && x <= 26 && (y >= 9 && y <= 12 || y >= 19 && y <= 22 && (x < 10 || x > 21) || y > 12 && y < 19 && (x < 9 || x > 22)) {
				c = color.RGBA{87, 225, 193, 255}
			}
			if y >= 15 && y <= 17 && x > 9 && x < 22 {
				c = color.RGBA{255, 255, 255, 255}
			}
			img.SetRGBA(x, y, c)
		}
	}
	var b bytes.Buffer
	png.Encode(&b, img)
	if runtime.GOOS != "windows" {
		return b.Bytes()
	}
	header := []byte{0, 0, 1, 0, 1, 0, 32, 32, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0}
	binary.LittleEndian.PutUint32(header[14:], uint32(b.Len()))
	return append(header, b.Bytes()...)
}

func linkDialog() (link, bool) {
	for {
		raw, ok := prompt()
		if !ok {
			return link{}, false
		}
		address, code, err := invitation(raw)
		if err != nil {
			notify(err.Error())
			continue
		}
		if !confirm("¿Permitir que " + address + " controle el navegador dedicado de Browser Bridge? Podrá leer páginas y actuar con tus sesiones. No uses este perfil como navegador personal.") {
			return link{}, false
		}
		l, err := pair(address, code)
		if err != nil {
			notify(err.Error())
			continue
		}
		if saveLink(l) != nil {
			notify("No se pudo guardar el vínculo en el almacén seguro. Revoca el dispositivo en el servidor.")
			return link{}, false
		}
		return l, true
	}
}

func main() {
	dir := dataDir()
	if os.MkdirAll(dir, 0700) != nil || !singleInstance(dir) {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	base := filepath.Dir(exe)
	startup := len(os.Args) > 1 && os.Args[1] == "--startup"
	if !trayAvailable(startup) {
		return
	}
	l, err := loadLink()
	if err != nil {
		notify("No se pudo abrir el almacén de credenciales de Browser Bridge. Desbloquéalo y vuelve a abrir la aplicación.")
		return
	}
	if startup && l.Device == "" {
		return
	}
	if !startup && !autoEnabled() {
		marker := filepath.Join(dir, "startup-configured")
		if _, err := os.Stat(marker); os.IsNotExist(err) {
			if setAuto(true) == nil {
				os.WriteFile(marker, []byte("1"), 0600)
			} else {
				notify("No se pudo activar el inicio automático.")
			}
		}
	} else if autoEnabled() {
		os.WriteFile(filepath.Join(dir, "startup-configured"), []byte("1"), 0600)
	}
	actions := make(chan string, 8)
	systray.Run(func() {
		systray.SetIcon(icon())
		systray.SetTooltip("Browser Bridge")
		if runtime.GOOS == "windows" {
			systray.SetOnClick(func(m systray.IMenu) { m.ShowMenu() })
		}
		state := systray.AddMenuItem("Browser Bridge", "")
		state.Disable()
		add := func(title, action string) { systray.AddMenuItem(title, "").Click(func() { actions <- action }) }
		systray.AddSeparator()
		add("Vincular equipo…", "pair")
		if b := os.Getenv("ABB_DESKTOP_BROWSER"); b == "" || b == "chrome" {
			add("Configurar Chrome y Sync…", "setup")
		}
		add("Abrir en privado", "private")
		add("Pausar y cerrar navegador", "pause")
		add("Reanudar conexión", "resume")
		add("Dormir ahora", "sleep")
		systray.AddSeparator()
		auto := systray.AddMenuItemCheckbox("Iniciar al entrar en el sistema", "", autoEnabled())
		auto.Click(func() {
			if setAuto(!autoEnabled()) != nil {
				go notify("No se pudo cambiar el inicio automático.")
				return
			}
			if autoEnabled() {
				auto.Check()
			} else {
				auto.Uncheck()
			}
		})
		add("Desvincular…", "forget")
		add("Salir", "quit")
		d := desktop{dir: dir, current: l, update: state.SetTitle, notify: notify, approve: confirm, actions: actions, idle: 5 * time.Minute, released: time.Minute,
			setup: func() *exec.Cmd { return setupChrome(filepath.Join(dir, "chrome-stable")) },
			command: func() *exec.Cmd {
				profile := "profile"
				if b := os.Getenv("ABB_DESKTOP_BROWSER"); b == "" || b == "chrome" {
					profile = "chrome-stable"
				}
				return workerCommand(base, filepath.Join(dir, profile))
			}}
		if l.Device == "" {
			actions <- "pair"
		}
		go func() { d.run(); systray.Quit() }()
	}, func() {})
}
