package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/godbus/dbus/v5"
	"golang.org/x/sys/unix"
)

func dataDir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "share", "browser-bridge")
}

var instance *os.File

func singleInstance(dir string) bool {
	var err error
	instance, err = os.OpenFile(filepath.Join(dir, "instance"), os.O_CREATE|os.O_RDWR, 0600)
	return err == nil && unix.Flock(int(instance.Fd()), unix.LOCK_EX|unix.LOCK_NB) == nil
}
func trayAvailable(startup bool) bool {
	bus, err := dbus.ConnectSessionBus()
	if err == nil {
		defer bus.Close()
		for i := 0; i < 30; i++ {
			var found bool
			if bus.BusObject().Call("org.freedesktop.DBus.NameHasOwner", 0, "org.kde.StatusNotifierWatcher").Store(&found) == nil && found {
				return true
			}
			if !startup {
				break
			}
			time.Sleep(time.Second)
		}
	}
	notify("Activa una bandeja StatusNotifier (por ejemplo, la de KDE o AppIndicator en GNOME) y vuelve a abrir Browser Bridge.")
	return false
}
func prompt() (string, bool) {
	data, err := exec.Command("/usr/bin/zenity", "--entry", "--title=Browser Bridge", "--width=490", "--hide-text", "--text=Pega la invitación de Browser Bridge", "--ok-label=Continuar").Output()
	return strings.TrimSpace(string(data)), err == nil
}
func confirm(msg string) bool {
	return exec.Command("/usr/bin/zenity", "--question", "--no-markup", "--title=Browser Bridge", "--width=430", "--text="+msg).Run() == nil
}
func notify(msg string) {
	exec.Command("/usr/bin/zenity", "--info", "--no-markup", "--title=Browser Bridge", "--width=430", "--text="+msg).Run()
}
func workerCommand(base, profile string) *exec.Cmd {
	return exec.Command("/usr/bin/node", filepath.Join(base, "apps", "desktop", "worker.mjs"), profile)
}
func marker() string { return filepath.Join(dataDir(), "linked") }
func saveLink(l link) error {
	data, _ := json.Marshal(l)
	cmd := exec.Command("/usr/bin/secret-tool", "store", "--label=Browser Bridge", "application", "argon-browser-bridge")
	cmd.Stdin = bytes.NewReader(data)
	if err := cmd.Run(); err != nil {
		return err
	}
	return os.WriteFile(marker(), []byte("1"), 0600)
}
func loadLink() (link, error) {
	if _, err := os.Stat(marker()); os.IsNotExist(err) {
		return link{}, nil
	}
	data, err := exec.Command("/usr/bin/secret-tool", "lookup", "application", "argon-browser-bridge").Output()
	if err != nil {
		return link{}, err
	}
	var l link
	err = json.Unmarshal(data, &l)
	return l, err
}
func forgetLink() error {
	if err := exec.Command("/usr/bin/secret-tool", "clear", "application", "argon-browser-bridge").Run(); err != nil {
		return err
	}
	return os.Remove(marker())
}
func startupFile() string {
	dir, _ := os.UserConfigDir()
	return filepath.Join(dir, "autostart", "browser-bridge.desktop")
}
func autoEnabled() bool { _, err := os.Stat(startupFile()); return err == nil }
func setAuto(on bool) error {
	path := startupFile()
	if !on {
		return os.Remove(path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte("[Desktop Entry]\nType=Application\nName=Browser Bridge\nExec=/usr/bin/browser-bridge --startup\nTryExec=/usr/bin/browser-bridge\n"), 0600)
}

func setupChrome(profile string) *exec.Cmd {
	return exec.Command("/opt/google/chrome/chrome", "--user-data-dir="+profile, "--no-default-browser-check", "--disable-background-mode", "chrome://settings/youAndGoogle")
}
