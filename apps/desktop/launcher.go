package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

const restartForUpdate = 42

func readVersion(root, name string) int {
	b, _ := os.ReadFile(filepath.Join(root, name))
	n, _ := strconv.Atoi(string(b))
	return max(n, desktopAlpha)
}

func writeVersion(root, name string, n int) error {
	f, err := os.CreateTemp(root, ".version-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(strconv.Itoa(n))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(root, name))
}

// The installed executable owns the instance lock. Only a verified archive,
// never an executable path from the feed or a mutable extracted cache, is reused.
func supervise(root, base string, args []string) {
	active := readVersion(root, "active")
	next := active
	for {
		trial := next > active
		if trial && writeVersion(root, "highest", next) != nil {
			next = active
			continue
		}
		dir, err := os.MkdirTemp(root, ".run-")
		if err != nil {
			return
		}
		exe := base
		if next > desktopAlpha {
			// Expiration governs admission, not continued offline use.
			now := time.Unix(0, 0)
			if trial {
				now = time.Now()
			}
			var f *os.File
			f, err = checkedArchive(versionPath(root, next), next, releaseKey(), now)
			if err == nil {
				err = unpack(f, dir)
				f.Close()
			}
			exe = filepath.Join(dir, trayName())
		}
		var restart, ready bool
		if err == nil {
			marker := filepath.Join(dir, ".ready")
			cmd := exec.Command(exe, append([]string{"--tray", marker}, args...)...)
			restart, ready = runTray(cmd, marker, trial, func() error { return writeVersion(root, "active", next) })
		}
		os.RemoveAll(dir)
		if !ready {
			if trial {
				next = active
				continue
			}
			if next == desktopAlpha {
				return
			}
			active = desktopAlpha
			next = active
			continue
		}
		if trial {
			if active > desktopAlpha {
				os.RemoveAll(versionPath(root, active))
			}
			active = next
		}
		if !restart {
			return
		}
		args = nil // A tray was already running, including on an unpaired device.
		next = readVersion(root, "pending")
		if next <= active || next <= readVersion(root, "highest") {
			next = active
		}
	}
}

func runTray(cmd *exec.Cmd, marker string, trial bool, commit func() error) (restart, ready bool) {
	if cmd.Start() != nil {
		return false, false
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if trial {
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		timeout := time.NewTimer(90 * time.Second)
		defer timeout.Stop()
		for !ready {
			select {
			case <-done:
				return false, false
			case <-timeout.C:
				cmd.Process.Kill()
				<-done
				return false, false
			case <-ticker.C:
				if _, err := os.Stat(marker); err == nil {
					if commit() != nil {
						cmd.Process.Kill()
						<-done
						return false, false
					}
					ready = true
				}
			}
		}
	}
	err := <-done
	return cmd.ProcessState.ExitCode() == restartForUpdate, ready || err == nil || cmd.ProcessState.ExitCode() == restartForUpdate
}

func (p *pool) idle() bool {
	for _, s := range p.slots {
		if s != nil {
			select {
			case <-s.done:
			default:
				return false
			}
		}
	}
	return true
}

// Only the desktop event loop can claim an update. Finished children do not
// send a parent event, so revisit their state while an instance is running.
func upgradeWhenIdle(ch <-chan int, p *pool, free bool, retry *<-chan time.Time) <-chan int {
	if ch == nil || !free {
		return nil
	}
	if p.idle() {
		return ch
	}
	if *retry == nil {
		*retry = time.After(5 * time.Second)
	}
	return nil
}
