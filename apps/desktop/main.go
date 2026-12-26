package main

import (
	_ "embed"
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/energye/systray"
)

//go:embed argon.png
var argonPNG []byte

func icon() []byte {
	if runtime.GOOS != "windows" {
		return argonPNG
	}
	header := []byte{0, 0, 1, 0, 1, 0, 128, 128, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0}
	binary.LittleEndian.PutUint32(header[14:], uint32(len(argonPNG)))
	return append(header, argonPNG...)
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
	root := filepath.Join(dir, "versions")
	if os.MkdirAll(root, 0700) != nil {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	if len(os.Args) < 3 || os.Args[1] != "--tray" {
		if singleInstance(root) {
			supervise(root, exe, os.Args[1:])
		}
		return
	}
	marker := os.Args[2]
	if filepath.Dir(filepath.Dir(marker)) != root || filepath.Base(marker) != ".ready" || !singleInstance(dir) {
		return
	}
	os.Args = append(os.Args[:1], os.Args[3:]...)
	var restarting atomic.Bool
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
		devices := systray.AddMenuItem("Mis dispositivos", "")
		var peers []*systray.MenuItem
		roster := func(rows []peer) {
			for i, p := range rows {
				if i == len(peers) {
					item := devices.AddSubMenuItem("…", "")
					item.Disable()
					peers = append(peers, item)
				}
				title := "⚫ " + p.Name + " · Desconectado"
				if p.Online {
					title = "🟢 " + p.Name + " · Conectado"
				}
				if p.Self {
					title += " (este equipo)"
				}
				peers[i].SetTitle(title)
				peers[i].Show()
			}
			for i := len(rows); i < len(peers); i++ {
				peers[i].Hide()
			}
		}
		var states [extraSlots + 1]*systray.MenuItem
		for i := 0; i <= extraSlots; i++ {
			label := "Principal"
			prefix := ""
			if i > 0 {
				label = fmt.Sprintf("Hilo %d", i)
				prefix = fmt.Sprintf("thread %d ", i)
			}
			menu := systray.AddMenuItem(label, "")
			states[i] = menu.AddSubMenuItem("Disponible", "")
			states[i].Disable()
			button := func(title, action string) {
				menu.AddSubMenuItem(title, "").Click(func() { actions <- prefix + action })
			}
			button("Tomar control humano", "lock")
			button("Ver solicitud de ayuda", "help")
			button("Devolver control", "share")
			button("Permitir grabación y envío", "record-yes")
			button("Rechazar grabación", "record-no")
			button("Descartar grabación", "discard")
			if i > 0 {
				button("Cerrar instancia", "quit")
			}
		}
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
		upgrades := make(chan int)
		updateMenu(dir, upgrades)
		add("Desvincular…", "forget")
		add("Salir", "quit")
		d := desktop{upgrades: upgrades, restart: func() { restarting.Store(true) }, dir: dir, current: l, roster: roster, view: func(index int, s string) { states[index].SetTitle(s) }, update: func(s string) { state.SetTitle(s); states[0].SetTitle(s) }, notify: notify, approve: confirm, actions: actions, idle: 5 * time.Minute, released: time.Minute,
			setup: func() *exec.Cmd { return setupChrome(filepath.Join(dir, "chrome-stable")) },
			command: func(dir string) *exec.Cmd {
				profile := "profile"
				if b := os.Getenv("ABB_DESKTOP_BROWSER"); b == "" || b == "chrome" {
					profile = "chrome-stable"
				}
				return workerCommand(base, filepath.Join(dir, profile))
			}}
		if l.Device == "" {
			actions <- "pair"
		}
		signal, err := os.OpenFile(marker, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil || signal.Close() != nil {
			systray.Quit()
			return
		}
		go func() { d.run(); systray.Quit() }()
	}, func() {})
	if restarting.Load() {
		os.Exit(restartForUpdate)
	}
}
