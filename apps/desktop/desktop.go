package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type desktop struct {
	upgrades       <-chan int
	restart        func()
	child          *slot
	conn           *session
	view           func(int, string)
	roster         func([]peer)
	dir            string
	command        func(string) *exec.Cmd
	setup          func() *exec.Cmd
	update         func(string)
	notify         func(string)
	approve        func(string) bool
	actions        chan string
	current        link
	idle, released time.Duration
}

func (d *desktop) run() {
	var children pool
	var network chan event
	var cancel context.CancelFunc
	var online *session
	var worker *engine
	var pending, handoff string
	var configuring chan error
	var private, waiting, allowed, recording, mobile bool
	var approval chan bool
	var held call
	resetFiles := func(hidden bool) {
		allowed = false
		approval = nil
		if worker != nil {
			_ = json.NewEncoder(worker.input).Encode(call{Name: "local_reset", Args: json.RawMessage(fmt.Sprintf("{\"hidden\":%t}", hidden))})
		}
	}
	var timeout, deadline <-chan time.Time
	out := make(chan output, 8)
	lock := filepath.Join(d.dir, "paused")
	_, err := os.Stat(lock)
	paused := !os.IsNotExist(err)
	status := func() {
		switch {
		case configuring != nil:
			d.update("Configurando Chrome · conexión pausada")
		case private:
			d.update("Privado · agentes desconectados")
		case paused:
			d.update("Conexión pausada")
		case d.current.Device == "":
			d.update("Sin vincular")
		case online == nil:
			d.update("Reconectando…")
		case mobile:
			d.update("Control móvil · Agente bloqueado")
		case waiting && handoff != "":
			d.update("🟠 Ayuda solicitada · Agente bloqueado")
		case waiting:
			d.update("🟠 Bloqueo humano · Tu turno")
		case worker == nil:
			d.update("🟢 Conectado · en reposo")
		case pending == "record-consent":
			var take struct{ Tab int }
			json.Unmarshal(held.Args, &take)
			d.update(fmt.Sprintf("🟠 Grabar pestaña con ID %d y enviar al gateway", take.Tab))
		case recording:
			d.update("🔴 Grabando pestaña")
		default:
			d.update("Conectado · navegador activo")
		}
	}
	start := func() {
		if d.child != nil {
			network = d.child.events
			online = d.conn
		} else if !paused && d.current.Device != "" {
			var ctx context.Context
			ctx, cancel = context.WithCancel(context.Background())
			network = make(chan event)
			go connect(ctx, d.current, network)
		}
		status()
	}
	stop := func() {
		children.stop()
		if d.child == nil && d.roster != nil {
			d.roster(nil)
		}
		if cancel != nil {
			cancel()
		}
		allowed = false
		approval = nil
		network = nil
		online = nil
		pending = ""
		deadline = nil
	}
	sleep := func() {
		allowed = false
		approval = nil
		recording = false
		worker.close()
		worker = nil
		handoff = ""
		timeout = nil
		waiting = false
		mobile = false
		private = false
		status()
	}
	reply := func(id string, data json.RawMessage) {
		if online != nil && id != "" {
			select {
			case online.replies <- response{id, data}:
			default:
				online.socket.Close()
			}
		}
	}
	wake := func(req call) error {
		if worker == nil {
			var err error
			worker, err = startEngine(d.command(d.dir), out)
			if err != nil {
				return err
			}
		}
		if private {
			resetFiles(true)
		}
		if err := json.NewEncoder(worker.input).Encode(req); err != nil {
			return err
		}
		pending = req.Name
		deadline = time.After(32 * time.Second)
		return nil
	}
	review := func() {
		if waiting && handoff != "" && worker != nil {
			_ = json.NewEncoder(worker.input).Encode(call{Name: "local_help"})
		}
	}
	handBack := func() {
		if waiting && pending == "" {
			if worker == nil || json.NewEncoder(worker.input).Encode(call{Name: "local_share"}) == nil {
				handoff = ""
				waiting = false
				mobile = false
				timeout = time.After(d.idle)
				status()
			}
		}
	}
	var id string
	var retry <-chan time.Time
	start()
	for {
		select {
		case <-retry:
			retry = nil
		case n := <-upgradeWhenIdle(d.upgrades, &children, worker == nil && pending == "" && configuring == nil && !private && !waiting && !recording && approval == nil, &retry):
			if writeVersion(filepath.Join(d.dir, "versions"), "pending", n) == nil {
				stop()
				d.restart()
				return
			}
			d.update("Error al activar la actualización")
		case err := <-configuring:
			configuring = nil
			status()
			if err != nil {
				d.notify("Chrome terminó con un error. La conexión sigue pausada.")
			}
		case action := <-d.actions:
			if action == "discard" && worker != nil && recording && pending == "" {
				_ = json.NewEncoder(worker.input).Encode(call{Name: "local_discard"})
				recording = false
				status()
				continue
			}
			if action == "record-yes" || action == "record-no" {
				if pending != "record-consent" {
					continue
				}
				pending = ""
				deadline = nil
				if action == "record-no" {
					reply(id, result("Recording declined.", true))
				} else if err := wake(held); err != nil {
					reply(id, result("Recorder unavailable.", true))
					sleep()
				}
				held = call{}
				status()
				continue
			}
			if d.child == nil && children.action(action) {
				continue
			}
			if configuring != nil && action != "quit" {
				d.notify("Cierra primero la ventana de configuración de Chrome. Al terminar, selecciona Reanudar conexión para compartir.")
				continue
			}
			switch action {
			case "lock":
				if worker != nil && !private && (!waiting || mobile || handoff != "") {
					// A pending preview can be discarded without closing Chrome.
					preview := handoff != "" && !mobile && pending == "browser_viewer"
					mobile = false
					handoff = ""
					if pending == "permission" || pending == "record-consent" {
						reply(id, result("Human lock active.", true))
						approval = nil
						held = call{}
						deadline = nil
						pending = ""
					}
					if preview {
						reply(id, result("Human lock active.", true))
						id = ""
						pending = "discard-viewer"
					} else if pending != "" {
						// Stop an in-flight browser action before showing the lock, never forward
						// its response or treat the next command as a retry.
						reply(id, result("Interrupted by human lock. Outcome unknown.", true))
						pending = ""
						deadline = nil
						sleep()
					}

					waiting = true
					timeout = nil
					allowed = false
					recording = false
					if worker != nil {
						_ = json.NewEncoder(worker.input).Encode(call{Name: "local_lock"})
					}
					status()
				}
			case "help":
				review()
			case "share":
				handBack()
			case "quit":
				stop()
				sleep()
				return
			case "pair":
				if d.current.Device != "" {
					d.notify("Ya hay un equipo vinculado a " + d.current.Address + ". Desvincula primero para cambiar de servidor.")
					continue
				}
				if l, ok := linkDialog(); ok {
					d.current = l
					start()
				}
			case "forget":
				if d.current.Device == "" || !confirm("¿Desvincular este equipo y cerrar el navegador? El perfil se conserva. Revoca también el equipo en el gateway.") {
					continue
				}
				stop()
				sleep()
				if err := forgetLink(); err != nil {
					d.notify("No se pudo eliminar la credencial local.")
					continue
				}
				d.current = link{}
				status()
			case "pause", "private", "setup":
				if waiting && action != "pause" {
					continue
				}
				if action == "setup" && worker != nil {
					d.notify("Guarda tu trabajo y selecciona Dormir ahora antes de configurar Chrome.")
					continue
				}
				if err := os.WriteFile(lock, []byte("paused"), 0600); err != nil {
					d.notify("No se pudo guardar la pausa.")
					continue
				}
				paused = true
				busy := pending != ""
				stop()
				if action == "setup" {
					// Native account setup has no automation worker or remote debugging.
					cmd := d.setup()
					if cmd == nil || cmd.Start() != nil {
						status()
						d.notify("Instala Google Chrome Stable. La conexión sigue pausada.")
						continue
					}
					configuring = make(chan error, 1)
					go func(done chan error) { done <- cmd.Wait() }(configuring)
					status()
					continue
				}
				// Do not let an interrupted action leak its response to a future session.
				if busy || action == "pause" {
					sleep()
				}
				if action == "private" {
					timeout = nil
					waiting = false
					mobile = false
					private = true
					resetFiles(true)
					if worker == nil {
						if wake(call{Name: "browser_wake", Args: json.RawMessage("{}")}) != nil {
							sleep()
							d.notify("No se pudo abrir el navegador.")
						}
					}
				}
				status()
			case "resume":
				if !paused {
					continue
				}
				if pending != "" {
					continue
				}
				private = false
				resetFiles(false)
				if worker != nil {
					timeout = time.After(d.idle)
				}
				if err := os.Remove(lock); err != nil && !os.IsNotExist(err) {
					d.notify("No se pudo quitar la pausa.")
					continue
				}
				paused = false
				start()
			case "sleep":
				if waiting {
					continue
				}
				if pending != "" {
					d.notify("Hay una acción en curso. Pausa para interrumpirla.")
					continue
				}
				sleep()
			}
		case ev := <-network:
			switch ev.action {
			case "online":
				online = ev.conn
				status()
			case "presence":
				if d.roster != nil && ev.conn == online {
					d.roster(ev.request.Presence)
				}
			case "offline":
				children.stop()
				recording = false
				if d.roster != nil {
					d.roster(nil)
				}
				resetFiles(private)
				online = nil
				if pending != "" {
					pending = ""
					deadline = nil
					sleep()
				}
				status()
			case "revoked":
				stop()
				sleep()
				if forgetLink() == nil {
					d.current = link{}
				}
				status()
				d.notify("El gateway rechazó el vínculo. Genera una invitación nueva.")
			case "call":
				req := ev.request
				if ev.conn != online || online == nil {
					continue
				}
				if req.Instance != "" && d.child == nil {
					if err := children.send(d, ev); err != nil {
						reply(req.ID, result(err.Error(), true))
					}
					continue
				}
				if pending != "" {
					reply(req.ID, result("Device busy.", true))
					continue
				}
				if waiting && !(req.Name == "browser_viewer" && (mobile || handoff != "")) {
					if req.Name == "browser_status" {
						reply(req.ID, result(map[string]any{"phase": "running", "humanLock": true, "waitingForHuman": true, "actionsPaused": true}, false))
					} else {
						reply(req.ID, result("Human lock active. Wait for local handoff.", true))
					}
					continue
				}
				if worker == nil && req.Name != "browser_wake" {
					if req.Name == "browser_status" || req.Name == "browser_release" {
						reply(req.ID, result(map[string]any{"mode": "shared", "phase": "sleeping", "humanLock": false, "workflow": false, "actionsPaused": false, "pausedMs": 0}, false))
					} else {
						reply(req.ID, result("Browser sleeping. Call browser_wake, then browser_tabs.", true))
					}
					continue
				}
				id = req.ID
				if req.Name == "browser_release" {
					allowed = false
				}
				var op struct {
					Op  string
					Tab int
				}
				if req.Name == "browser_files" {
					var fields map[string]json.RawMessage
					if json.Unmarshal(req.Args, &fields) != nil || json.Unmarshal(fields["op"], &op.Op) != nil {
						reply(id, result("Invalid file request.", true))
						continue
					}
					if op.Op == "record_start" {
						if json.Unmarshal(fields["tab"], &op.Tab) != nil || recording || op.Tab < 1 {
							reply(id, result("Check recording state and tab.", true))
							continue
						}
						held = req
						pending = "record-consent"
						deadline = time.After(30 * time.Second)
						status()
						continue
					}
				}
				if req.Name == "browser_files" && !allowed && !strings.HasPrefix(op.Op, "record_") {
					held = req
					pending = "permission"
					approval = make(chan bool, 1)
					deadline = time.After(28 * time.Second)
					host := d.current.Address
					go func(answer chan bool) {
						answer <- d.approve("¿Permitir transferencias con " + host + " durante esta sesión? Podrá recibir descargas de Browser Bridge y adjuntar archivos de su carpeta de envíos a páginas web. El permiso termina al liberar, desconectar o dormir.")
					}(approval)
					continue
				}
				if err := wake(req); err != nil {
					reply(id, result("Browser worker unavailable. Check installation.", true))
					sleep()
				}
			}
		case yes := <-approval:
			approval = nil
			deadline = nil
			pending = ""
			if !yes {
				reply(id, result("Transfer permission denied.", true))
				continue
			}
			allowed = true
			if err := wake(held); err != nil {
				reply(id, result("Transfer unavailable.", true))
				sleep()
			}
			held = call{}
		case msg := <-out:
			if msg.from != worker {
				continue
			}
			if msg.data == nil {
				locked := waiting
				if pending != "" {
					reply(id, result("Browser closed. Outcome unknown. Check browser_tabs.", true))
				}
				pending = ""
				deadline = nil
				sleep()
				if locked {
					waiting = true
					status()
				} else if d.child != nil {
					return
				}
				continue
			}
			var r struct {
				LocalReview, LocalReady string
				IsError                 bool
				Content                 []struct{ Text string }
			}

			json.Unmarshal(msg.data, &r)
			// Local events are never MCP responses. Ignore stale panels and
			// never let a help button release an unrelated manual lock.
			if r.LocalReview != "" || r.LocalReady != "" {
				if handoff != "" && r.LocalReview == handoff {
					review()
				} else if handoff != "" && r.LocalReady == handoff {
					handBack()
				}
				continue
			}
			if len(r.Content) > 0 && (pending == "browser_files" || pending == "browser_status") {
				var state struct{ Recording *bool }
				if json.Unmarshal([]byte(r.Content[0].Text), &state) == nil && state.Recording != nil {
					recording = *state.Recording
				}
			}
			name := pending
			pending = ""
			deadline = nil
			if name == "discard-viewer" {
				continue
			}
			if private {
				if r.IsError {
					sleep()
					d.notify("No se pudo abrir el navegador. Revisa Google Chrome Stable y el perfil dedicado.")
				}
				continue
			}
			reply(id, msg.data)
			if !r.IsError {
				switch name {
				case "browser_viewer":
					// Frames never extend idle time. Only explicit handback unlocks MCP.
					var state struct{ Mine, Shared bool }
					if len(r.Content) > 0 && json.Unmarshal([]byte(r.Content[0].Text), &state) == nil {
						if state.Mine {
							mobile = true
							waiting = true
							recording = false
							allowed = false
							timeout = nil
						} else if state.Shared && mobile {
							mobile = false
							waiting = false
							handoff = ""
							timeout = time.After(d.idle)
						}
					}
				case "browser_request_human":
					var info struct{ HandoffID string }
					if len(r.Content) > 0 {
						json.Unmarshal([]byte(r.Content[0].Text), &info)
					}
					handoff = info.HandoffID
					waiting = true
					timeout = nil
					allowed = false
					recording = false
				case "browser_release":
					if d.child != nil {
						sleep()
						return
					}
					recording = false
					waiting = false
					mobile = false
					timeout = time.After(d.released)
				case "browser_status": // Status polling must not postpone sleep.
				default:
					if !waiting {
						timeout = time.After(d.idle)
					}
				}
			}
			status()
		case <-deadline:
			if pending == "record-consent" {
				reply(id, result("Recording not approved in tray.", true))
				pending = ""
				held = call{}
				status()
				continue
			}
			if approval != nil {
				approval = nil
				deadline = nil
				pending = ""
				reply(id, result("Permission timed out.", true))
				continue
			}
			reply(id, result("Browser timeout. Outcome unknown. Inspect tabs before retrying.", true))
			deadline = nil
			pending = ""
			sleep()
		case <-timeout:
			if d.child != nil && pending == "" {
				sleep()
				return
			}
			if pending != "" {
				timeout = time.After(time.Second)
			} else {
				sleep()
			}
		}
	}
}
