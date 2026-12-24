package main

import (
	"fmt"
	"os"
	"os/exec"

	"time"
)

// Extra instances never get a pairing credential. Each owns one worker,
// ephemeral profile, file grant, human lock and independent idle timer.
const extraSlots = 3

type slot struct {
	key     string
	index   int
	events  chan event
	actions chan string
	done    chan struct{}
}
type pool struct{ slots [extraSlots]*slot }

func (p *pool) stop() {
	for _, s := range p.slots {
		if s != nil {
			select {
			case s.actions <- "quit":
			case <-s.done:
			}
		}
	}
	for i, s := range p.slots {
		if s != nil {
			<-s.done
			p.slots[i] = nil
		}
	}
}
func (p *pool) send(d *desktop, ev event) error {
	key := ev.request.Instance
	free := -1
	for i, s := range p.slots {
		if s != nil {
			select {
			case <-s.done:
				p.slots[i] = nil
				s = nil
			default:
			}
		}
		if s == nil {
			if free < 0 {
				free = i
			}
			continue
		}
		if s.key == key {
			select {
			case s.events <- ev:
				return nil
			case <-s.done:
				return fmt.Errorf("Instance closed")
			}
		}
	}
	if !ev.request.Create || ev.request.Name != "browser_wake" {
		return fmt.Errorf("Instance expired. Request a new instance")
	}
	if free < 0 {
		return fmt.Errorf("All extra instances are occupied")
	}
	dir, err := os.MkdirTemp(d.dir, "thread-")
	if err != nil {
		return fmt.Errorf("Cannot allocate profile")
	}
	s := &slot{key: key, index: free + 1, events: make(chan event, 1), actions: make(chan string, 8), done: make(chan struct{})}
	p.slots[free] = s
	child := *d
	child.upgrades = nil
	child.dir = dir
	child.child = s
	child.conn = ev.conn
	child.actions = s.actions
	child.update = func(text string) {
		if d.view != nil {
			d.view(s.index, text)
		}
	}
	child.command = func(dir string) *exec.Cmd {
		cmd := d.command(dir)

		if cmd.Env == nil {
			cmd.Env = os.Environ()
		}
		cmd.Env = append(cmd.Env, fmt.Sprintf("ABB_INSTANCE_LABEL=Hilo %d", s.index))
		return cmd
	}
	s.events <- ev
	go func() {
		defer close(s.done)
		defer os.RemoveAll(dir)
		defer child.update("Disponible")
		child.run()
	}()
	return nil
}
func (p *pool) action(action string) bool {
	var index int
	var name string
	if _, err := fmt.Sscanf(action, "thread %d %s", &index, &name); err != nil {
		return false
	}
	if index >= 1 && index <= extraSlots {
		if s := p.slots[index-1]; s != nil {
			select {
			case s.actions <- name:
			case <-s.done:
			case <-time.After(time.Second):
			}
		}
	}
	return true
}
