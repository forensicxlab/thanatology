// Terminal.tsx
import { useEffect, useRef } from "react";
import { Terminal as Xterm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { invoke } from "@tauri-apps/api/core";

/** Mirrors `TerminalLaunchProfile` in src-tauri/src/modules/th_terminal.rs. */
interface TerminalLaunchProfile {
  shell: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
}

export default function Terminal() {
  const terminalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!terminalRef.current) return;

    // Leave convertEol off: the PTY line discipline already emits CRLF, and
    // translating bare LF breaks full-screen programs (vim, less, top).
    const term = new Xterm({
      windowsMode: false,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(terminalRef.current);

    const safeFit = () => {
      try {
        if (terminalRef.current && terminalRef.current.clientWidth > 0 && terminalRef.current.clientHeight > 0) {
          fitAddon.fit();
        }
      } catch (e) {
        console.warn("Terminal fit failed:", e);
      }
    };

    // Use a small timeout or rAF to ensure the DOM has updated
    requestAnimationFrame(safeFit);

    const resizeObserver = new ResizeObserver(() => safeFit());
    resizeObserver.observe(terminalRef.current);

    let disposed = false;
    let ptyId: number | null = null;
    let spawning = false;
    let updateLease: number | null = null;
    let exited = false;
    const releaseUpdateLease = () => {
      if (updateLease === null) return;
      const id = updateLease;
      updateLease = null;
      void invoke("updater_release_terminal", { id }).catch(console.error);
    };
    const inputSubscription = term.onData((data) => {
      if (ptyId !== null && !exited) void invoke("plugin:pty|write", { pid: ptyId, data }).catch(console.error);
    });
    const resizeSubscription = term.onResize(({ cols, rows }) => {
      if (ptyId !== null && !exited) void invoke("plugin:pty|resize", { pid: ptyId, cols, rows }).catch(console.error);
    });

    // The backend resolves the user's login shell and the environment a
    // native terminal would provide (TERM, locale, login profile).
    invoke<number>("updater_hold_terminal")
      .then(async (id) => {
        updateLease = id;
        if (disposed) {
          releaseUpdateLease();
          return null;
        }
        return invoke<TerminalLaunchProfile>("get_terminal_launch_profile");
      })
      .then(async (profile) => {
        if (disposed || !profile) {
          releaseUpdateLease();
          return;
        }
        // Await the native spawn so failures release the update lease. The
        // tauri-pty JS wrapper hides its initialization promise and errors.
        spawning = true;
        ptyId = await invoke<number>("plugin:pty|spawn", {
          file: profile.shell,
          args: profile.args,
          termName: "Terminal",
          cols: term.cols,
          rows: term.rows,
          cwd: profile.cwd,
          env: profile.env,
          encoding: null,
          handleFlowControl: null,
          flowControlPause: null,
          flowControlResume: null,
        });
        spawning = false;
        const pid = ptyId;
        void invoke<number>("plugin:pty|exitstatus", { pid }).then((exitCode) => {
          exited = true;
          if (disposed) releaseUpdateLease();
          else term.write(`\r\n\r\n[Process exited with code ${exitCode}]\r\n`);
        }).catch(console.error);
        if (disposed) {
          void invoke("plugin:pty|kill", { pid }).catch(console.error);
          return;
        }
        void (async () => {
          while (!disposed) {
            const data = await invoke<string>("plugin:pty|read", { pid });
            if (!data) break;
            if (!disposed) term.write(data);
          }
        })().catch((error) => { if (!disposed) console.error(error); });
      })
      .catch((error) => {
        releaseUpdateLease();
        if (!disposed) {
          term.write(`Unable to start a shell: ${String(error)}\r\n`);
        }
      });

    return () => {
      disposed = true;
      resizeObserver.disconnect();
      inputSubscription.dispose();
      resizeSubscription.dispose();
      if (ptyId !== null && !exited) void invoke("plugin:pty|kill", { pid: ptyId }).catch(console.error);
      // Keep admission blocked until an existing shell has actually exited.
      if ((!spawning && ptyId === null) || exited) releaseUpdateLease();
      term.dispose();
    };
  }, []);

  return <div ref={terminalRef} style={{ width: "100%", height: "95%" }} />;
}
