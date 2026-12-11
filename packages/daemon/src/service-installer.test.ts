import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  installDaemonServiceFile,
  renderDaemonServiceSpec,
  uninstallDaemonServiceFile,
} from "./service-installer.js";

test("renderDaemonServiceSpec generates launchd, systemd --user, and Windows service specs and installs/uninstalls cleanly", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-svc-"));
  const stateDir = path.join(tmpHome, ".kipivo");

  try {
    const macSpec = installDaemonServiceFile({
      platform: "darwin",
      homeDir: tmpHome,
      kipivoBinPath: "/usr/local/bin/kipivo",
      stateDir,
      runnerBinaryPath: "/usr/local/bin/kipivod",
    });
    assert.equal(fs.existsSync(macSpec.unitPath), true);
    assert.equal(macSpec.content.includes("com.kipivo.daemon"), true);
    assert.equal(macSpec.content.includes("--runner-bin"), true);

    const linuxSpec = renderDaemonServiceSpec({
      platform: "linux",
      homeDir: tmpHome,
      kipivoBinPath: "/usr/local/bin/kipivo",
      stateDir,
    });
    assert.equal(linuxSpec.content.includes("UMask=0077"), true);
    assert.equal(linuxSpec.enableHint.includes("systemctl --user"), true);

    const winSpec = renderDaemonServiceSpec({
      platform: "win32",
      homeDir: tmpHome,
      kipivoBinPath: "C:\\Kipivo\\kipivo.cmd",
      stateDir,
    });
    assert.equal(winSpec.enableHint.includes("schtasks"), true);

    const removed = uninstallDaemonServiceFile({
      platform: "darwin",
      homeDir: tmpHome,
      stateDir,
    });
    assert.equal(removed.removed, true);
    assert.equal(fs.existsSync(macSpec.unitPath), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
