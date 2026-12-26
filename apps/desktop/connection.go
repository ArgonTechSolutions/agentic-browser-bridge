package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

type link struct{ Address, Device, Token string }
type call struct {
	Instance string          `json:"instance,omitempty"`
	Create   bool            `json:"create,omitempty"`
	Presence []peer          `json:"presence,omitempty"`
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Args     json.RawMessage `json:"args"`
}
type peer struct {
	Name   string
	Online bool
	Self   bool
}
type response struct {
	ID     string          `json:"id"`
	Result json.RawMessage `json:"result"`
}
type session struct {
	socket  *websocket.Conn
	replies chan response
}
type event struct {
	action  string
	conn    *session
	request call
}

var dialer = websocket.Dialer{HandshakeTimeout: 10 * time.Second}
var invitationPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{22}$`)

func invitation(raw string) (string, string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.RequestURI() != "/device" || !invitationPattern.MatchString(u.Fragment) {
		return "", "", errors.New("Invitación inválida. Pega el enlace completo del gateway.")
	}
	code := u.Fragment
	u.Fragment = ""
	return u.String(), code, nil
}

func pair(address, code string) (link, error) {
	ws, _, err := dialer.Dial(address, nil)
	if err != nil {
		return link{}, errors.New("No se pudo conectar. Verifica la red y el certificado del servidor.")
	}
	defer ws.Close()
	ws.SetReadLimit(4096)
	ws.SetReadDeadline(time.Now().Add(12 * time.Second))
	ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
	var msg struct{ Type, Device, Token string }
	if ws.WriteJSON(map[string]string{"type": "pair", "code": code}) != nil || ws.ReadJSON(&msg) != nil || msg.Type != "paired" || msg.Device == "" || msg.Token == "" {
		return link{}, errors.New("El servidor rechazó la invitación. Genera otra y vuelve a intentarlo.")
	}
	return link{address, msg.Device, msg.Token}, nil
}

// Keep reading even during a long tool call so control frames still reach the gateway.
func connect(ctx context.Context, l link, events chan<- event) {
	emit := func(e event) bool {
		select {
		case events <- e:
			return true
		case <-ctx.Done():
			return false
		}
	}
	delay := time.Second
	for ctx.Err() == nil {
		ws, _, err := dialer.DialContext(ctx, l.Address, nil)
		if err == nil {
			s := &session{ws, make(chan response, extraSlots+1)}
			stop := context.AfterFunc(ctx, func() { ws.Close() })
			ws.SetReadLimit(512 * 1024)
			ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
			err = ws.WriteJSON(map[string]string{"type": "connect", "desktopV2": "yes", "viewerV1": "yes", "device": l.Device, "token": l.Token})
			ws.SetReadDeadline(time.Now().Add(12 * time.Second))
			var welcome struct{ Type string }
			if err == nil {
				err = ws.ReadJSON(&welcome)
			}
			if err == nil && welcome.Type == "ready" {
				delay = time.Second
				heartbeat := ws.PingHandler()
				ws.SetReadDeadline(time.Now().Add(45 * time.Second))
				ws.SetPingHandler(func(data string) error { ws.SetReadDeadline(time.Now().Add(45 * time.Second)); return heartbeat(data) })
				done := make(chan struct{})
				go func() {
					for {
						select {
						case <-done:
							return
						case r := <-s.replies:
							ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
							if ws.WriteJSON(r) != nil {
								ws.Close()
								return
							}
						}
					}
				}()
				emit(event{action: "online", conn: s})
				for ctx.Err() == nil {
					var req call
					err = ws.ReadJSON(&req)
					if err == nil && req.Name == "presence" {
						if !emit(event{action: "presence", conn: s, request: req}) {
							break
						}
						continue
					}
					if err != nil || req.ID == "" || !strings.HasPrefix(req.Name, "browser_") || !emit(event{action: "call", conn: s, request: req}) {
						break
					}
				}
				close(done)
				emit(event{action: "offline", conn: s})
			}
			stop()
			ws.Close()
			if websocket.IsCloseError(err, 4003) {
				emit(event{action: "revoked"})
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(30*time.Second, delay*2)
	}
}
