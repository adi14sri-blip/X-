# Reverse-engineering notes: Kimi 3.2.25 + Kimi Installer

These notes record what was learned by statically analysing the Kimi desktop
installer and the Kimi app bundle, and how that informed **Ximi** and the
original **Ximi Installer**. Ximi contains no Kimi code, assets, telemetry or
phone-home behaviour.

## 1. Method

| Item | Detail |
| --- | --- |
| Installer analysed | `Kimi Installer.app` on mounted volume `Kimi Installer 3.2.25-arm64` (macOS arm64) |
| Installer bundle id / version | `com.moonshot.kimichat.installer` / `3.2.25` (min macOS 12.0) |
| Installer executable | `Kimi Installer.app/Contents/MacOS/Kimi Installer`, extracted as `/KimiInstaller`, md5 `4adaaefb6100a927e2210067b8bd2807` |
| Embedded payload | `Contents/Helpers/Kimi.app` (the full app is inside the installer bundle) |
| Tooling | Ghidra 12.2 headless (`analyzeHeadless` + a small post-script that decompiles every function and dumps symbols, imports and strings) |
| Coverage | 1,615 functions recovered; 1,613 decompiled cleanly; 2 failed with p-code "improperly aligned instruction" errors in a data/exception region |
| App bundle | `Kimi.app` is an Electron-style app; its main-process JavaScript and gateway resources (including `out/main/kernel-bundle.mjs`) were extracted and inspected. The 54 KB `Kimi` Mach-O (`md5 1b9f2c985116e390573d2147351677a1`) is only the native launcher; the substantive logic and UI live in the bundled JavaScript/resources. |

Key decompiled functions referenced below (addresses are Ghidra image-base
addresses for `/KimiInstaller`):

| Address | Symbol |
| --- | --- |
| `0x1000305f8` | `KimiInstallerApp.install` |
| `0x100033604` | `KimiInstallerApp.mountedInstallerDmgURL` |
| `0x100033ba0` | `KimiInstallerApp.promptUserToQuitRunningApp` |
| `0x100033f64` | `KimiInstallerApp.waitForInstalledBundleToBecomeIdle` |
| `0x1000341d0`, `0x1000331cc` | `copyPayload` / `readAttributionState` |
| `0x100008a14` | `replaceAppPayload` closure |
| `0x1000343e0` | `KimiInstallerApp.writeAttributionState` |
| `0x100035c58` | `KimiInstallerApp.cleanupLegacyStagingApps` |
| `0x100037830` | `KimiInstallerApp.mountedImages` |
| `0x100019d20` | `buildAttributionState` |
| `0x100022344` | `buildInstallerTelemetryBody` |
| `0x100025c14` | `InstallerTelemetry.send` |

## 2. What Kimi Installer does

### 2.1 Identity, payload and origin check

- Target bundle id `com.moonshot.kimichat`, payload folder `Kimi.app`, located
  under `Contents/Helpers` inside the installer bundle.
- Installer bundle id `com.moonshot.kimichat.installer`; executable name read
  from `CFBundleExecutable`.
- Reads the payload's version from its `Info.plist` and refuses to run when the
  payload version is missing (`payload_version_missing` /
  `installer.error.payloadVersionMissing`).
- Uses `/usr/bin/hdiutil info -plist` to list mounted disk images
  (`mountedImages`), and `mountedInstallerDmgURL` checks whether the installer
  is actually running from its mounted DMG before proceeding.

### 2.2 Single-instance lock

- Lock file `/tmp/kimi-dmg-installer.lock`.
- `InstallerLock` records pid/fd plus filesystem identity (`device`, `inode`)
  and a `released` state; the UI shows `installer.status.alreadyInstalling`
  ("Kimi is already being installed. Please wait…") when a live lock exists.
- Lock ownership is verified so a concurrent or stale installer cannot silently
  overwrite the installed app.

### 2.3 Running-process detection and termination

- Uses libproc (`proc_listallpids`, `proc_pidpath`) to find processes running
  from the target/Kimi bundle, including duplicate copies.
- If Kimi is running, `promptUserToQuitRunningApp` shows an alert
  (`installer.alert.running.title` = "Kimi Is Running") with Quit/Cancel
  semantics.
- `waitForInstalledBundleToBecomeIdle` waits for the installed bundle to become
  idle before replacing it; leftover background processes block installation
  (`background_processes_running` / `installer.error.backgroundProcesses`).
- Process handling includes identity/timing checks (`process changed while
  preparing termination`, `process is not safe to terminate`, `process cleanup
  timed out`).

### 2.4 Staging, backup, activation and rollback

- `copyPayload` copies the embedded payload into a staging directory named
  `Kimi.app.installing-…` next to the target in `/Applications`.
- `cleanupLegacyStagingApps` removes stale staging bundles from earlier runs.
- `replaceAppPayload` moves the existing `Kimi.app` to `Kimi.app.backup`, moves
  the staging bundle into place, and on failure restores the backup. The
  rollback-failure text is explicit: "The new version couldn't be activated,
  and the previous version couldn't be restored. Do not continue reinstalling."
  (`activation_and_rollback_failed` / `installer.error.rollbackFailed`).
- The previous-version backup is intentionally retained after a successful
  upgrade (log: "installed successfully; old backup retained at …").
- Quarantine (`com.apple.quarantine`) is stripped recursively from the copied
  bundle using `removexattr` (`stripQuarantineAttributeTree`).
- Permission and disk-space failures map to localized user-facing errors
  (`installer.error.permissionDenied`; `out_of_space`, `permission_denied`).

### 2.5 Attribution file (local state)

- `writeAttributionState` / `readAttributionState` maintain
  `pc-attribution.json` under
  `~/Library/Application Support/kimi-desktop/Preferences/`.
- `buildAttributionState` records fields such as:
  `telemetry_schema_version`, `installer_source` (`mac_dmg_installer`),
  `install_time_ms`, `is_new_install`, `attribution_state` (`captured` or
  `missing_download_id`), `source_filename`, `download_id`,
  `first_download_id`, `install_id`, `version`, and
  `welcome_onboarding_pending`.
- A download id is parsed from the DMG filename suffix `--downloadid-…`; the
  decompiled regex validates a 32-hex id with a `0c` prefix
  (`^0c[a-f0-9]{32}$`). Upgrades keep the original `first_download_id` and
  `download_id` when the new installer has none.

### 2.6 Telemetry and WebBridge

- `InstallerTelemetry` sends installation events to
  `https://gator.volces.com/list`, with a local outbox at
  `~/Library/Application Support/Kimi/installer-telemetry-outbox`.
- Event names include `kimi_work_installer_started`,
  `kimi_work_install_failed` (and retry/failure stages) and
  `kimi_work_install_succeeded`. The body carries app/platform identifiers,
  session/user/web ids, timestamps, event parameters and error classes
  (`out_of_space`, `permission_denied`, `activation_and_rollback_failed`,
  `background_processes_running`, `payload_version_missing`).
- Separately, the installer looks after a per-user helper at
  `~/.kimi-webbridge/bin/kimi-webbridge`: it preserves/upgrades the helper
  (`.upgraded-version`), queries a local `/status` endpoint, verifies process
  ownership/identity and applies timeouts, logging a warning if the version
  could not be preserved.

### 2.7 Localization

- `en.lproj` and `zh-Hans.lproj` `Localizable.strings` cover the installer UI:
  window title, statuses (`installing`, `alreadyInstalling`, `installedOpening`,
  `installedOpenManually`, `installFailed`, `quitRequired`,
  `cancelledRunning`), errors and action labels.

## 3. What Ximi took from this — and what it deliberately does not

Ximi Installer is an original, zero-dependency Node.js implementation. The
*shape* of the flow above (embedded payload, lock with stale-owner recovery,
running-app guard, staging → backup → activate with rollback, quarantine strip,
local attribution file) is modelled on Kimi Installer because those are sound
installer behaviours. None of Kimi's code, binaries, images or localized
strings are copied.

| Kimi Installer behaviour | Ximi Installer (`installer/install.mjs`, `installer/build.mjs`) |
| --- | --- |
| Embedded `Contents/Helpers/Kimi.app` payload | Embedded `Contents/Helpers/Ximi.app` payload built from the repo |
| Swift/AppKit installer app, `com.moonshot.kimichat.installer` | Shell-launched Node installer app, `com.ximi.installer`; payload `com.ximi.chat` |
| `/tmp/kimi-dmg-installer.lock` lock with owner identity | `<tmp>/ximi-installer.lock` JSON lock (pid, host, timestamp), atomic `wx` create, stale if dead pid / corrupt / older than 10 minutes; `XIMI_LOCK_PATH` override |
| libproc scan for Kimi processes + alert/wait | `ps` scan for processes whose command line runs from the target `Ximi.app` (self and installer pids ignored); fail with `APP_RUNNING`, `--wait` to wait, `--force` to terminate |
| Staging `.installing`, backup `.backup`, rollback, retained backup | `.Ximi.app.installing-<pid>`, `.Ximi.app.backup`, rename-based activation with backup restore on failure, backup retained on success; stale staging cleanup |
| `removexattr` quarantine strip | `xattr -dr com.apple.quarantine` (macOS) after copy |
| `pc-attribution.json` (`download_id`, `first_download_id`, `install_id`, …) | `~/.ximi` (`XIMI_HOME`) / `installer-attribution.json` with the same id concepts, `--downloadid-<id>` parsing, upgrade retention, `attribution_state: captured | missing_download_id`, plus explicit `telemetry: false` |
| hdiutil-based mounted-DMG origin verification | Not needed for a single-file installer; `build.mjs` uses `hdiutil` only to create the distributable DMG |
| Telemetry to `https://gator.volces.com/list` with outbox | **Removed.** No network calls, no outbox, no identifiers leave the machine |
| `~/.kimi-webbridge` helper preservation | **Removed.** No helper binary, daemon or localhost service |
| `/Applications` fixed target | `/Applications` by default; `--app-dir` / `XIMI_INSTALL_DIR` override for tests and custom installs |
| GUI-only installer | CLI flags (`--status`, `--dry-run`, `--json`, `--uninstall`, `--purge`, `--force`, `--wait`, `--no-open`, `--no-attribution`) plus Finder alert fallback when launched without a terminal |
| Localized strings | Own English messages; no `.lproj` resources copied |

Error/exit codes in Ximi mirror the categories found in the installer's
telemetry/error classes: `ALREADY_INSTALLING` (11), `APP_RUNNING` (12),
`PERMISSION_DENIED` (13), `OUT_OF_SPACE` (14), `ROLLBACK_FAILED` (15),
`INVALID_PAYLOAD` (16), `NOT_INSTALLED` (17), `INSTALL_FAILED` (18).

## 4. Kimi app bundle findings used by Ximi

- `Kimi.app` exposes a system prompt assembled from multiple sections in
  `out/main/kernel-bundle.mjs`, including `system.md`, `coding_default` and
  `delivering_work_default`. `lib/prompt.mjs` is a chat-adapted rewrite of the
  general behaviours found there (match the user's language, answer first,
  light Markdown structure, plain language, fit surrounding code, be honest
  about what was not verified, treat compaction summaries as accurate).
  Tool/shell-only instructions were replaced with chat-appropriate rules since
  Ximi has no shell or file-editing tools.
- Kimi's hosted web-chat prompt is applied by Moonshot's servers and is not
  included in the desktop bundle, so it was not recoverable from the app.
- No Kimi API keys, tokens or credentials were present in the installer and
  none are bundled in Ximi. Ximi's provider list and plan-routing rules are its
  own; the provider keys are whatever the user configures.

## 5. Reproducing the analysis / build

Ghidra headless (paths are examples; the extracted binary and output directory
must exist):

```bash
analyzeHeadless /tmp/ghidra-proj XimiInstaller \
  -import /path/to/KimiInstaller \
  -overwrite -analysisTimeoutPerFile 600 \
  -scriptPath /path/to/ghidra-scripts \
  -postScript DumpProgram.java /tmp/kimi-dump
```

Build and test Ximi's installer:

```bash
npm test                        # includes test/installer.test.mjs
npm run build:installer         # writes dist/Ximi.app, dist/Ximi Installer.app (+ .zip/.dmg on macOS)
```

### Caveats

- The two failed decompilations are inside a non-code/aligned-data region and
  do not block reading the installer logic; all functions referenced above
  decompiled cleanly.
- Ghidra's `/KimiInstaller` analysis is for the arm64 build 3.2.25 only. Other
  versions may differ.
- macOS may attach `com.apple.quarantine` to downloaded, unsigned Ximi builds;
  Ximi Installer strips it from the app it installs, and the README shows the
  one-line `xattr` command for the installer itself if Gatekeeper blocks it.
