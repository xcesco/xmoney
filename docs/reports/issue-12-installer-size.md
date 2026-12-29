# Issue #12 report — Windows installer size: measured, attributed, reduced

**Status**: implemented and verified on the GH Windows runner (the
dispatch-only `windows.yml`); the installed-app simulation passes on
master (run 52604462845). The reduction itself shipped with #36 (the
native Money reader) plus a release profile (`d551e83`); this issue
adds the measurement campaign, the CI recording and the verdict.
**Date**: 2026-12-29. **Decision**: keep `offlineInstaller` (§6); the
`downloadBootstrapper` comparison config is kept on the branch
`measure/webview-download-12` @ `0eade1e` as this report's provenance.

## 1. What the issue asked for

Build #4 reported **328 MiB** for `XMoney-0.1.0-x64-setup.exe` with no
component attribution. The issue asks to:

1. reproduce the baseline and measure each component's compressed
   contribution with controlled comparison builds; report the installed
   disk usage separately;
2. account for the WebView2 offline runtime, the Temurin 17 JRE, the
   Money helper + dependency JARs and the Rust/Tauri executable with
   its embedded Angular assets; check duplicates, debug files and
   unused resources;
3. implement and benchmark the effective reductions — evaluate jlink,
   release stripping and NSIS compression where applicable — and record
   the build/install-time trade-offs;
4. preserve the self-contained offline installer; if WebView2 dominates,
   document the optional online installer's savings separately, without
   silently introducing network or preinstalled-runtime requirements.

Acceptance: before/after sizes in MiB (absolute and percentage), the
component breakdown and remaining constraints, the installer size
recorded in CI; a smaller installer verified on a clean Windows x64 VM
without preinstalled Java or WebView2; UI assets and Money import
verified with the synthetic plain and password-protected fixtures in
coordination with #11, any pre-existing import failure documented
separately.

## 2. Before / after

| Build | Commit | Config | Installer size |
|---|---|---|---|
| Baseline (the issue's 328 MiB) | `f1e41f8` (run 52572715866) | JRE + jars bundled, offlineInstaller, **no release profile** | **327.6 MiB** (343,558,530 B, sha256 `41b4bb89…f721`) |
| Build #4 referenced by the issue | `bb18e67` (run 52526225111) | same config | **327.7 MiB** (343,567,516 B) |
| After #36 + release profile | `8556bf5` (run 52600181575) | native reader, offlineInstaller, strip + thin LTO + cu=1 (`d551e83`) | **294.3 MiB** (308,635,068 B, sha256 `6492a4e4…99b`) |
| Comparison: online-installer option | `eddeaec` (run 52600220661); re-measured on `0eade1e` (run 52602888675) | same + downloadBootstrapper (WebView2 fetched at install) | **9.1 MiB** (9,547,709 B, sha256 `c5d97188…0e8`) |

Savings (baseline → after): **−33.3 MiB = −10.2%** — the whole of it
from #36's JRE/jar removal plus the profile's stripping (the payload
below is untouched by either). Savings (the documented online-installer
option vs the offline installer): **−285.2 MiB = −96.9%** (−97.2% vs
the baseline). The yml-only fixes `9335018`/`e783598` do not change the
EXE; the re-dispatched builds `52601200548`/`52601239478` confirm the
sizes and add the installed-usage measurement + artefacts.

## 3. Component breakdown (measured)

7z lists the NSIS solid LZMA:23 archive; per-file *compressed* sizes
are not exposed (solid stream), so the component contributions come
from the uncompressed inventory + the controlled comparison builds:

| Component | Uncompressed | Compressed contribution | Fate |
|---|---|---|---|
| WebView2 offline runtime installer (`MicrosoftEdgeWebView2RuntimeInstaller.exe`) | 281.5 MiB (1 file) | **285.2 MiB** (294.3 − 9.1 measured delta; the payload is an already-compressed exe and LZMA adds nothing — the 3.7 MiB excess over the raw size is a solid-block context effect: NSIS compresses the archive as one LZMA stream, so removing a 281.5 MiB file shifts the dictionary context for everything after it) | stays on master (offline installer preserved); the online option is §6 |
| Temurin 17 JRE (x64) | 125.1 MiB (317 files; standalone zip 43.9 MiB) | **the bulk of the 33.3 MiB** (327.6 − 294.3, the #36 + release-profile delta; the JDK tree compresses ≈4:1 inside the solid stream) | **gone** — #36 (pure Rust reader) |
| Helper + dependency jars (bcprov 7.9, jackcess 1.3, encrypt 0.1, mny-helper 0.02 MiB) | 9.4 MiB | (included in the 33.3 MiB above; jars are zip-compressed, ≈1:1) | **gone** — #36 |
| App executable (`xmoney-desktop.exe`, Angular assets embedded) | **22.34 MiB baseline → 21.80 MiB after** (−0.54 MiB, −2.4%: the native reader swap added Rust code but strip + thin LTO + cu=1 more than offset it — measured from both installers' 7z inventories) | ≈9.0 MiB (the comparison installer's 9.10 MiB total is 21.90 MiB raw → a 2.41:1 solid-stream ratio on the exe) | stays |
| NSIS plugin dir + stub/headers | 0.10–0.2 MiB (5 files baseline; 6 in the downloadBootstrapper variant — `NSISdl.dll`, the download plugin) | ≈0.1–0.2 MiB | stays |
| **Total uncompressed (baseline)** | **438.4 MiB** | → 327.6 MiB (74.7% overall) | |

The WebView2 offline payload is **96.9% of the current installer** —
the issue's "if WebView2 dominates" condition holds decisively. After
#36 the whole archive compresses 303.4 → 294.3 MiB (**97.0%**, vs 74.7%
at the baseline): the installer is now essentially a *stored* WebView2
payload plus the exe — there is no compression left to win.

Duplicates / debug files / unused resources (acceptance §2): the
baseline shipped `jre/.gitkeep` (0 B) and the four jars — all gone with
#36. MSVC keeps symbols in `.pdb` files that are never bundled, so the
installer carries no debug payload. No duplicates found — and the
cross-check below pins the one asset that matters.

Cross-check: the app executable is **byte-identical in size in both
installers** (21.80 MiB in the offline and in the downloadBootstrapper
inventories) — the `webviewInstallMode` swap touches only the payload,
never the app binary; the embedded Angular assets therefore ship
identically in both variants (the web/e2e suites are unchanged).

## 4. Installed disk usage (reported separately)

The verification step measures the installed tree (the per-user
`$INSTDIR` = `%LOCALAPPDATA%\XMoney`; the WebView2 runtime is
machine-wide and never lands there):

| Variant | Run | Installed usage |
|---|---|---|
| offlineInstaller (master config) | 52602882988 | **21.9 MiB (22,940,237 B)** |
| downloadBootstrapper (comparison) | 52602888675 | **21.9 MiB (22,940,237 B)** — identical |

The two variants install the same per-user tree (the runtime is
machine-wide in both; the exe is byte-identical), so the measurement is
a clean apples-to-apples one — and it isolates the story: the 285 MiB
delta is purely the WebView2 payload that runs from `$TEMP` and
installs machine-wide, never in `$INSTDIR`.

The baseline's installed tree is derived the same way: 438.4 MiB
uncompressed − 281.5 MiB WebView2 (machine-wide under the same
webview2.nsh logic) ≈ **156.9 MiB**, cross-checked by the inventory
(22.34 exe + 125.1 JRE + 9.4 jars + ~0.2 plugins ≈ 157.0). Measured
vs derived: **21.9 vs ~156.9 MiB = −86%** installed usage — the
per-user footprint the issue actually cares about.

## 5. Clean-VM verification and #11 coordination

**The runner is not a literally clean VM**: windows-latest ships the
Evergreen WebView2 runtime, and `webview2.nsh` skips its whole section
when the runtime's `pv` registry marker is readable — the embedded
281.5 MiB redist would end up carry-only. The verification step
therefore **simulates** the clean case: it blanks the marker (HKLM
WOW6432Node + the HKCU fallback, try/catch) before the silent install,
so the embedded offline redist actually executes. Run **52604462845**
(master @ `5846179`) **SUCCESS**: silent install exit 0, the app alive
12 s after launch, `%APPDATA%\it.xmoney\xmoney.sqlite` bootstrapped.
The redist branch evidence ("marker blanked, the embedded offline
redist runs during install" + the lenient post-check — "re-established
the marker" vs "ran without rewriting") goes to the run's step summary
only (it is not in `--log`).

The "without preinstalled Java" half of the acceptance is structural:
since #36 there is no runtime Java anywhere — the native reader is pure
Rust and the runner has no system JRE.

**Import verification (#11 coordination)**: `windows.yml`'s
packaged-import regression is now the Rust probe
(`cargo test -p xmoney-import --lib` from `desktop/src-tauri`) — the
golden byte-parity export + the plain and password-protected fixtures,
through the native reader. #11's original failure (the platform-named
`java.exe` test artefact) is documented separately from size-related
regressions: fixed in `1aa7919`, and moot after #36 (the probe no
longer stages a JRE). The installed-app scenario #11 asked for is the
simulation above (silent install + launch + bootstrap on the runner).

## 6. Remaining constraints and the verdict

- **jlink**: moot — #36 removed Java entirely (no runtime to trim).
- **NSIS compression**: tauri-bundler hardcodes solid LZMA:23;
  `NsisConfig` exposes no compression knob (verified against
  tauri-utils 2.11.1). The 97.0% ratio says there is nothing left to
  win anyway.
- **Release profile**: `desktop/src-tauri/Cargo.toml`
  `[profile.release]` — `strip = true`, `lto = "thin"`,
  `codegen-units = 1` (`d551e83`). Measured on the exe: −2.4% *after*
  the native reader grew it (§3); the NSIS pass is unchanged (§2's
  build-step timings below).
- **Build/install-time trade-offs** (acceptance §3), measured from the
  run logs (step-level timings, tauri-bundler 2.13 / NSIS 3.13):

  | | offlineInstaller (master) | downloadBootstrapper (comparison) |
  |---|---|---|
  | **Build step** (`tauri build`, cargo + NSIS) | 419.7 s | 427.8 s |
  | Whole run (8 dispatches measured) | 6.5–12.3 min | 6.5–10.0 min |

  The build-step difference (8 s, download variant nominally *slower*)
  is **within runner noise** — the cargo compile (~6–7 min) dominates
  and the NSIS LZMA:23 pass over the 281.5 MiB payload adds seconds,
  not minutes (the payload is already-compressed data; LZMA scans it
  fast). The offline installer's real cost is **distribution**: a
  294.3 MiB download vs 9.1 MiB (32×), and NSIS extraction of the
  runtime at install time. Install-time behaviour of the online option:
  the installer embeds the ~1.8 MB Evergreen bootstrapper and NSISdl
  downloads it at install; the bootstrapper fetches the runtime
  (~150–200 MB) **only when absent** — on Windows 11 / updated Windows
  10 (and on windows-latest) the download is skipped and install time
  is equivalent. On a genuinely clean, offline VM the bootstrapper
  variant needs the network; the offline installer never does.

**Verdict**: keep `offlineInstaller` on master (the issue's
"self-contained offline installer" constraint). The online variant is a
documented one-line config change (`webviewInstallMode` in
`tauri.conf.json`) worth revisiting only if the 294 MiB download
becomes a distribution problem.

## 7. CI record

Every dispatch of `windows.yml` now:

- writes the installer size (MiB) to the **step summary** ("Installer
  size (issue #12)") and to `dist/size.txt`, uploaded as an artefact
  together with the EXE and SHA256SUMS;
- records the **installed disk usage** as a second `size.txt` line and
  in the summary ("Installed app verified: … Installed disk usage:
  **X MiB**");
- runs the **clean-VM simulation** (§5): blanks the WebView2 `pv`
  marker, requires the silent install to exit 0, the installed app to
  stay alive and to bootstrap the owned database, and reports the
  redist branch in the summary;
- uploads with `if: !cancelled()` — a failing verification gate must
  not lose the comparison artefacts (this is how the 294.3 MiB
  inventory survived run 52601200548's expected failure).

The installed-app verification itself went through three path guesses
before the truth: tauri-bundler's `installer.nsi` + `config.rs`
(currentUser mode) settle it — the silent install puts
`xmoney-desktop.exe` (the Cargo bin basename, `File` carries no
`/oname`) in **`%LOCALAPPDATA%\XMoney`** (no `Programs` segment), the
app boots within 12 s and bootstraps `%APPDATA%\it.xmoney\xmoney.sqlite`.
The probe now throws a diagnostic listing the directory contents when
the app is missing, so the next layout change self-documents.

**Measurement branch**: `measure/webview-download-12` (merged with
master `67b23a4` at `0eade1e`) carries the one-line
`webviewInstallMode: downloadBootstrapper` comparison config and is
kept as this report's provenance — master itself stays on
`offlineInstaller`.