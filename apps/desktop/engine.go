package main

import (
	"bufio"
	"encoding/json"
	"io"
	"os/exec"
	"time"
)

type output struct {
	from *engine
	data json.RawMessage
}
type engine struct {
	input io.WriteCloser
	cmd   *exec.Cmd
	done  chan struct{}
}

func startEngine(cmd *exec.Cmd, out chan<- output) (*engine, error) {
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	e := &engine{in, cmd, make(chan struct{})}
	go func() {
		reader := bufio.NewScanner(stdout)
		reader.Buffer(nil, 17*1024*1024)
		for reader.Scan() {
			line := reader.Bytes()
			if !json.Valid(line) {
				break
			}
			out <- output{e, append([]byte(nil), line...)}
		}
		in.Close()
		cmd.Wait()
		close(e.done)
		out <- output{from: e}
	}()
	return e, nil
}

func (e *engine) close() {
	if e == nil {
		return
	}
	// EOF tells the worker to flush the persistent profile before exiting.
	e.input.Close()
	select {
	case <-e.done:
	case <-time.After(6 * time.Second):
		e.cmd.Process.Kill()
	}
}

func result(value any, failed bool) json.RawMessage {
	text, ok := value.(string)
	if !ok {
		b, _ := json.Marshal(value)
		text = string(b)
	}
	b, _ := json.Marshal(map[string]any{"isError": failed, "content": []any{map[string]string{"type": "text", "text": text}}})
	return b
}
