package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func dataDir() string { return filepath.Join(os.Getenv("LOCALAPPDATA"), "Argon", "BrowserBridge") }
func singleInstance(dir string) bool {
	id := "Local\\ArgonBrowserBridge"
	if dir != dataDir() {
		id += "Launcher"
	}
	name, _ := windows.UTF16PtrFromString(id)
	_, err := windows.CreateMutex(nil, false, name)
	return err == nil
}
func trayAvailable(bool) bool { return true }
func hidden(exe string, args ...string) *exec.Cmd {
	cmd := exec.Command(exe, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	return cmd
}
func workerCommand(base, profile string) *exec.Cmd {
	return hidden(filepath.Join(base, "node.exe"), filepath.Join(base, "apps", "desktop", "worker.mjs"), profile)
}
func prompt() (string, bool) {
	// The fixed dialog script never interpolates input or receives it on the command line.
	const dialog = `Add-Type -AssemblyName System.Windows.Forms
$f=New-Object Windows.Forms.Form
$f.Text='Browser Bridge'
$f.StartPosition='CenterScreen'
$f.TopMost=$true
$f.ShowInTaskbar=$true
$f.Add_Shown({$f.Activate();$t.Select()})
$f.FormBorderStyle='FixedDialog'
$f.MaximizeBox=$false
$f.MinimizeBox=$false
$f.ClientSize=New-Object Drawing.Size(460,147)
$l=New-Object Windows.Forms.Label
$l.SetBounds(20,18,420,24)
$l.Text='Pega la invitación de Browser Bridge'
$t=New-Object Windows.Forms.TextBox
$t.SetBounds(20,47,420,26)
$t.UseSystemPasswordChar=$true
$b=New-Object Windows.Forms.Button
$b.SetBounds(330,92,110,32)
$b.Text='Continuar'
$b.DialogResult='OK'
$f.AcceptButton=$b
$f.Controls.AddRange(@($l,$t,$b))
if ($f.ShowDialog() -eq 'OK') { [Console]::Write($t.Text) }`
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-STA", "-NonInteractive", "-Command", dialog)
	// Suppress the console only. SW_HIDE can hide the first WinForms dialog.
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
	b, err := cmd.Output()
	if err != nil {
		notify("No se pudo abrir el diálogo de Windows PowerShell.")
	}
	return strings.TrimSpace(string(b)), err == nil && len(b) > 0
}
func box(msg string, flags uint32) int32 {
	title, _ := windows.UTF16PtrFromString("Browser Bridge")
	text, _ := windows.UTF16PtrFromString(msg)
	n, _ := windows.MessageBox(0, text, title, flags|windows.MB_SETFOREGROUND)
	return n
}
func confirm(msg string) bool {
	return box(msg, windows.MB_YESNO|windows.MB_DEFBUTTON2) == 6 // Win32 IDYES
}
func notify(msg string) { box(msg, windows.MB_OK|windows.MB_ICONINFORMATION) }
func protect(data []byte, encrypt bool) ([]byte, error) {
	if len(data) == 0 {
		return nil, os.ErrInvalid
	}
	in := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var out windows.DataBlob
	var err error
	if encrypt {
		err = windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}
func linkFile() string { return filepath.Join(dataDir(), "device.dpapi") }
func saveLink(l link) error {
	data, _ := json.Marshal(l)
	encrypted, err := protect(data, true)
	if err != nil {
		return err
	}
	return os.WriteFile(linkFile(), encrypted, 0600)
}
func loadLink() (link, error) {
	b, err := os.ReadFile(linkFile())
	if os.IsNotExist(err) {
		return link{}, nil
	}
	if err != nil {
		return link{}, err
	}
	plain, err := protect(b, false)
	if err != nil {
		return link{}, err
	}
	var l link
	err = json.Unmarshal(plain, &l)
	return l, err
}
func forgetLink() error { return os.Remove(linkFile()) }

const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`

func autoEnabled() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	_, _, err = k.GetStringValue("ArgonBrowserBridge")
	return err == nil
}
func setAuto(on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		return k.DeleteValue("ArgonBrowserBridge")
	}
	exe := filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "BrowserBridge", "BrowserBridge.exe")
	return k.SetStringValue("ArgonBrowserBridge", `"`+exe+`" --startup`)
}

func setupChrome(profile string) *exec.Cmd {
	for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		base := os.Getenv(key)
		if !filepath.IsAbs(base) {
			continue
		}
		exe := filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe")
		if _, err := os.Stat(exe); err == nil {
			return exec.Command(exe, "--user-data-dir="+profile, "--no-default-browser-check", "--disable-background-mode", "chrome://settings/youAndGoogle")
		}
	}
	return nil
}
