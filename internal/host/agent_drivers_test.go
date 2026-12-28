package host

import "testing"

func TestDriverPolicy(t *testing.T) {
	seen := map[string]bool{}
	for _, driver := range externalDrivers {
		if seen[driver.id] || driver.id == "" || driver.start == nil || driver.prompt == "" || driver.validate == nil || driver.protocol == "" || driver.background || driver.browser || driver.invalid == nil {
			t.Fatal("invalid external policy", driver.id)
		}
		seen[driver.id] = true
		if driverFor(driver.id).protocol != driver.protocol {
			t.Fatal("unreachable adapter", driver.id)
		}
		if _, err := (Grant{Kind: "browser"}).apply(access{}, driver.id); err != errAccess {
			t.Fatal("acquired a browser", driver.id)
		}
		_, err := (Grant{Kind: "write", Enabled: true}).apply(access{}, driver.id)
		if (err == nil) != driver.write {
			t.Fatal("write policy", driver.id)
		}
		h := reviewHost(t)
		_, err = h.runtime.executeTask(t.Context(), savedTask{projectRef: h.space.folder.reference(), Provider: driver.id})
		if err != errConfig {
			t.Fatal("background task accepted an external program", err)
		}
	}
	if driverFor(sourcePiCLI).shell || !driverFor(sourceCodex).shell || driverFor(sourceACP).write || !driverFor("model").background {
		t.Fatal("adapter capabilities drifted")
	}
}
