# Sediment desktop

A desktop shell around the three sediment interfaces: river (`sediment-interface`), coast
(`coastal-sediment-interface`) and flume (`flume-interface`). Electron, one window.

The pages are loaded as they are. Nothing in their repos changes for the desktop, so the web
and the desktop stay one codebase.

**To set it up and use it:** [Mac](docs/mac.md), [Windows](docs/windows.md), [Linux](docs/linux.md). The [user's guide](docs/guide/index.html) explains every feature.

## What the shell adds

- **The pages come from disk.** Each is served under its own address (`app://river/`,
  `app://coast/`, `app://flume/`), so each keeps its own saved scene as it does in a browser.
  p5.js, which the pages ask a CDN for, is answered from `vendor/p5.min.js` (1.11.3, sha256
  `af51e6211e061b5ae463fbc5c3c1c272e5ca67fa560ed3513fde17325d837506`, the same file cdnjs lists).
  Every other request the page makes to the network is refused. The shell itself connects only
  when you run a case (below), and only to the machine named in Settings, with this computer's own `ssh`.
- **The tabs work.** A tab is a link to the public site of another model. The shell shows the
  local page of that model instead. The Model menu does the same (Ctrl or Cmd 1, 2, 3).
- **Scenes as files.** File > Save Scene writes what the page's own `captureScene()` returns into
  a `.sediment.json` file, with the model named. File > Open Scene reads one, changes to that
  model's page if needed, and hands the scene to the page's own `openSceneText()`. A bare
  `scene.json` from an exported case opens too.
- **Settings** (Cmd or Ctrl comma): where cases run and where the solvers are. See "Settings" below.
- **Run a case** (Run menu). See "Runs" below.
- **Unsaved changes.** The pages keep their own scene between visits, so closing loses no drawing. Sediment
  asks when a scene file is open and older than the drawing (closing, or going to another page), and when
  another scene or a result would replace a drawing that is in no file and no run (`unsaved.js`).
- **The user's guide** (Help menu, F1). `docs/guide/index.html`, the same page as on the web. The app carries its text and
  pictures. The clips stay on the web, and that window may fetch them from the public site and nothing else.
- **Full screen** (View menu, F11).

## Run

    npm install
    npm start                      # SEDIMENT_MODEL=coast starts on another page

In development the pages are read from checkouts of their own repos next to this folder, under these names:

    git clone https://github.com/bradcantrell/sediment-interface
    git clone https://github.com/bradcantrell/coastal-sediment-interface
    git clone https://github.com/bradcantrell/flume-interface

A change to a page shows on the next reload. A packaged build reads its own copy in `pages/<id>/`. `SEDIMENT_PAGES`
names another folder that holds `river/`, `coast/` and `flume/`.

## Packages

    npm run dist                   # on Linux: gathers the pages, builds, copies the files to dist/

| File in `dist/` | For | To use it |
|---|---|---|
| `Sediment-<v>-mac-arm64.zip` | Mac with Apple silicon | unzip, move `Sediment.app` to Applications, open |
| `Sediment-<v>-mac-x64.zip` | Mac with an Intel chip | the same |
| `Sediment-<v>-win-x64.exe` | Windows | double click. One file, nothing is installed |
| `Sediment-<v>-linux-amd64.deb` | Ubuntu, Debian | `sudo apt install ./Sediment-<v>-linux-amd64.deb` |

- **The pages in a build** are the last commit of each checkout next to this folder
  (`dev/collect_pages.js`, by `git archive`), so work in progress and notes never reach a build.
  Only the files the shell serves are kept. Help > About Sediment lists the commit of each page.
- **Not signed.** No Apple or Windows certificate is used. A Mac that got the zip through a
  browser or AirDrop will refuse the app until `xattr -cr /Applications/Sediment.app` is run in
  Terminal. A copy from a file share does not need that. Windows shows a SmartScreen warning the
  first time (More info, Run anyway).
- **Built on Linux**, which sets what could be built: a zip for the Mac and not a disk image, and
  a single program file for Windows and not an installer with a Start menu entry (that step
  needs Windows or wine). Both would come from building on a Mac and on Windows.
- **Checked:** `SEDIMENT_APP=<build folder>/linux-unpacked/sediment` runs the smoke test on the
  packaged Linux build. The Mac and Windows packages hold the same `app.asar` (same sha256). The Mac
  one is in use on Apple silicon. The Windows one has not been started on Windows yet.
- `dist/` and the working folders of a build are not in git. `BUILD` names the working folder
  (default `sediment-desktop-build` in the temporary folder, about 1.5 GB, safe to delete).

## Settings

Cases run on this computer or on another machine over ssh. A new install names no machine and no
solver. The settings are in `settings.json` in the app's data folder.

| | Coast (XBeach) | River, flume (OpenFOAM) |
|---|---|---|
| Windows | yes | no |
| Mac | no | yes, with OpenFOAM.app |
| Linux | yes | yes |

- **This computer** (`settings.js`): choose, find and test each solver, the runs folder, cores and a
  time limit. How a case runs here is under "Runs on this computer".
- **Test** starts the solver. XBeach is started in an empty folder and has to name itself. OpenFOAM has
  to be version 12 or later from openfoam.org, or v2412 or later from openfoam.com, with solvers that
  start. OpenFOAM.app on the Mac is the second kind, set up from the `bashrc` inside the app. The river's
  and the flume's cases hold what both need, and their Allrun picks by `WM_PROJECT_VERSION`.
- **Another machine**: its ssh name, the command that starts the runner there, and optionally how its
  shared folder is reached from here. `Load from a file` fills the window in from a JSON file with the
  same fields, so a lab can hand one out. It still has to be looked over and saved.

## Runs on this computer

`local.js` takes the same commands as a runner on another machine and gives the same answers, so the Runs
window and **open in page** work the same for both. It needs no Python and nothing installed but the solver.

- **A run is a process of its own**, so it goes on when Sediment is closed. It stops if the computer is
  shut down, and is then shown as failed. It runs below normal priority.
- **One run per solver at a time.** A second waits for the first.
- **Each run has a folder** in the runs folder (default `Documents/Sediment-Runs`): `run.json`, `job.json` (the
  solver and limits it was sent with), `case/`, `runner.log`. OpenFOAM cannot work in a path with a space
  in it, and Settings refuses one.
- **OpenFOAM on several cores:** meshing stays on one. The flow is split with `decomposePar`, run with
  `mpirun`, and joined again. The page's Allrun is not changed: a small script stands in front of
  the real solver (`foamRun`, `simpleFoam` or `interFoam`). XBeach runs on one core.
- **result.json** is made by `results.js`, the same sum as the page's `make_result.py`. When a page changes
  its `make_result.py`, `results.js` has to follow, and `dev/local_checks.js` compares the two.
- There is no memory limit on a run.
- **XBeach on Linux** has to be compiled. The 2018 source from github.com/openearth/xbeach built here with
  gfortran after one change (`src/xbeachlibrary/mnemoniciso.F90`, which newer compilers refuse), a `python`
  command on the PATH, `./configure --without-netcdf --without-mpi` and `make` without `-j`.

## Runs on another machine

A case can go to a machine with more room, a lab server for example, that this computer reaches with `ssh`
without a password. The runner there is yours to write, because it depends on that machine. `dev/test_runner.js`
is a small one, used by the checks, and shows every command and answer.

- **The shell starts it over ssh** as `<runner command> submit --model river --name NAME`, with the case's ZIP on
  its input, and as `status [ID ...]`, `log ID`, `result ID` and `cancel ID`. Each answers with one line of JSON.
- **Only this computer connects**, with its own `ssh` and BatchMode on, so it fails at once rather than ask for
  anything. It asks how the runs are going, and nothing connects back into it.
- **The runner** unpacks the case into a folder of its own, runs `sh ./Allrun` (OpenFOAM) or XBeach in it, then the
  case's own `make_result.py`, which writes the `result.json` that `result` gives back.
- **The shared folder** in Settings is optional. It turns a run's folder there into an address this computer can open.

## Results

Runs shows **open in page** for a finished run. The page opens the scene in the result and shows the result
beside it: on the river, OpenFOAM's flow, depth-averaged, against the live flow, and on the coast, XBeach's change of
bed against the interface's own over the same time. How each page shows a result is in that page's README. The
same `result.json` opens on the web with the page's **open** button, for a case run anywhere.

## Check

    xvfb-run -a node dev/smoke.js    # Linux; PLAYWRIGHT=<playwright-core folder> if not installed here

Twenty-eight checks on the real window: the pages come from the right place, the three pages load from disk and draw, the network is refused, a
checkout's notes and tools are not served, the tabs change page, a scene of each model goes
to a file and comes back, Settings starts empty, tests a solver and keeps what is saved, each page's export is caught for a run, and a river case sent with Run
This Case reaches the runner (started here without ssh, with OpenFOAM hidden from it so the run fails
at once), a run's result opens in its page from another page, and a coast case runs on this computer with a stand-in
solver, and the user's guide opens with its pictures. On a Linux machine where Electron's sandbox helper is not set up, add
`SEDIMENT_NO_SANDBOX=1` (tests only).

    node dev/local_checks.js         # the runner for this computer, without the window

Its parts (`quick`, `xbeach`, `openfoam`, `split`) are described at the top of the file. The last three run
the real solvers on small cases.

## When it runs badly

Help > Copy Speed Report puts a text report on the clipboard: the chip and whether the program
runs translated, what Chromium does with the graphics card, the grid and the card step of the
river, and three seconds of frame times measured in the page. Nothing is sent anywhere.

## Graphics switches

WebGPU is turned on (`enable-unsafe-webgpu`), for the river's flow step on the card. Chromium's
Vulkan feature is left off: on one Linux machine it turned every 2D canvas black. `SEDIMENT_GPU_FLAGS`
sets them (`webgpu`, `webgpu,vulkan` or `none`). Whether the river's card step runs inside
the shell on a machine with a working card is not checked yet.

## Not built yet

A Mac disk image and a Windows installer, signing,
second-screen output, sensors.

## License

MIT (`LICENSE`), as are the three pages. The app also carries p5.js (`vendor/`, LGPL 2.1, `vendor/p5.LICENSE.txt`)
and Electron with Chromium, whose licenses are in the packages. OpenFOAM and XBeach are not part of it.
