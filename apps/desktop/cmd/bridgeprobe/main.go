// Command bridgeprobe checks MyGo's WebView transport on a real desktop.
// It exposes two fixture methods and has no file, credential or process APIs.
// It talks to the runtime directly on purpose: internal/window deliberately
// exposes no raw channel, and this probe is what keeps that transport honest.
package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/egoist/mygo"
)

type Probe struct {
	canceled chan struct{}
	received chan bool
}

func (p *Probe) Stream(ctx context.Context, output *mygo.Channel[string]) error {
	for _, word := range []string{"first", "second"} {
		if err := output.Send(word); err != nil {
			return err
		}
	}
	<-ctx.Done()
	p.canceled <- struct{}{}
	return ctx.Err()
}

func (p *Probe) Report(ok bool) { p.received <- ok }

const page = `<!DOCTYPE html><meta charset="utf-8"><title>Kipivo transport check</title>
<script>
(async () => {
  const stop = new AbortController();
  const chunks = mygo.channel();
  const done = mygo.callWith("Probe.Stream", [chunks], { signal: stop.signal })
    .then(() => false, () => true);
  const values = [];
  for await (const chunk of chunks) {
    values.push(chunk);
    if (values.length === 2) stop.abort();
  }
  await mygo.call("Probe.Report", (await done) && values.join("/") === "first/second");
})();
</script>`

func main() {
	probe := &Probe{make(chan struct{}, 1), make(chan bool, 1)}
	confirmed := make(chan struct{})
	mygo.Bind(probe)
	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{Title: "Kipivo transport check", Hidden: true})
		win.Page().LoadHTML(page, "")
	})
	timer := time.AfterFunc(15*time.Second, func() {
		fmt.Fprintln(os.Stderr, "WebView stream or cancellation timed out")
		os.Exit(1)
	})
	defer timer.Stop()
	go func() {
		if !<-probe.received {
			fmt.Fprintln(os.Stderr, "unexpected stream result")
			os.Exit(1)
		}
		<-probe.canceled
		close(confirmed)
		mygo.App.Quit()
	}()
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "unable to run the MyGo desktop probe")
		os.Exit(1)
	}
	select {
	case <-confirmed:
		fmt.Println("PASS: WebView received ordered chunks, canceled Go, and completed a second call.")
	default:
		fmt.Fprintln(os.Stderr, "WebView quit before the checks finished")
		os.Exit(1)
	}
}
