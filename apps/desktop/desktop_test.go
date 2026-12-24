package main

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestInvitation(t *testing.T) {
	code := strings.Repeat("z", 22)
	valid := "wss://bridge.example/device"
	if url, secret, err := invitation(valid + "#" + code); err != nil || url != valid || secret != code {
		t.Fatal("valid invitation rejected")
	}
	for _, bad := range []string{"ws://bridge.example/device#" + code, valid + "?x#" + code, valid + "#bad", "wss://user@bridge.example/device#" + code, "wss://bridge.example/other#" + code} {
		if _, _, err := invitation(bad); err == nil {
			t.Error("accepted invalid invitation")
		}
	}
}

// Test-only entrypoint. Replace the GUI and shorten timers, preserving the wire protocol.
func TestDesktopHarness(t *testing.T) {
	if os.Getenv("ABB_TEST_DESKTOP") != "1" {
		t.Skip("run via test/desktop.integration.js")
	}
	input := bufio.NewScanner(os.Stdin)
	if !input.Scan() {
		t.Fatal("missing invitation")
	}
	url, code, err := invitation(input.Text())
	if err != nil {
		t.Fatal(err)
	}
	l, err := pair(url, code)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	actions := make(chan string, 8)
	go func() {
		for input.Scan() {
			actions <- input.Text()
		}
		actions <- "quit"
	}()
	d := desktop{dir: dir, current: l, actions: actions, roster: func(peers []peer) { fmt.Println("PEERS", peers) }, view: func(i int, s string) { fmt.Println("THREAD", i, s) }, idle: 8 * time.Second, released: 500 * time.Millisecond,
		command: func(dir string) *exec.Cmd {
			cmd := exec.Command("node", "--input-type=module", "-e", `import {serve} from './apps/desktop/worker.mjs';
    // Only the isolated test panel gets a simulated local user. Exercise
    // the actual button and worker event, without an unlock API in production.
    import {chromium} from 'playwright-core';
    const launch=chromium.launchPersistentContext.bind(chromium);
    chromium.launchPersistentContext=async(...args)=>{
      const context=await launch(...args);
      const browser=context.browser(),create=browser.newContext.bind(browser);
      browser.newContext=async options=>{
        const panel=await create(options);
        if(options.offline)panel.once('page',async page=>{
          try{
            await page.getByText('Hold A',{exact:true}).waitFor({timeout:3000});
            await page.locator('#ready').click();
          }catch{}
        });
        return panel;
      };
      return context;
    };
    await serve(process.env.TEST_PROFILE,{headless:true,chromiumSandbox:false,executablePath:process.env.CHROMIUM_PATH});`)
			cmd.Env = append(os.Environ(), "TEST_PROFILE="+filepath.Join(dir, "profile"))
			cmd.Stderr = os.Stderr
			return cmd
		}, update: func(s string) { fmt.Println(s) }, approve: func(string) bool { fmt.Println("CONSENT"); return true }, notify: func(s string) { fmt.Println(s) }}
	d.run()
}

func TestNativeSetupStaysPaused(t *testing.T) {
	dir := t.TempDir()
	actions := make(chan string, 3)
	states := make(chan string, 10)
	d := desktop{dir: dir, actions: actions, update: func(s string) { states <- s }, notify: func(msg string) { t.Error(msg) },
		setup: func() *exec.Cmd { return exec.Command(os.Args[0], "-test.run=^TestInvitation$") }}
	done := make(chan struct{})
	go func() { defer close(done); d.run() }()
	actions <- "setup"
	for _, want := range []string{"Sin vincular", "Configurando Chrome · conexión pausada", "Conexión pausada"} {
		select {
		case got := <-states:
			if got != want {
				t.Fatalf("got %s, expected %s", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("setup timed out")
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "paused")); err != nil {
		t.Fatal(err)
	}
	actions <- "quit"
	<-done
}
