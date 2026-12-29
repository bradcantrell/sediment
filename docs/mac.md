# Set up Sediment on a Mac

Sediment opens the river, the coast and the flume in one window. On a Mac it can also run river and flume cases with OpenFOAM, a separate free program that you install once. You can draw and explore without it.

**The downloads are coming soon.** The releases page is still empty. Until they are there, the [river](https://bradcantrell.github.io/sediment-interface/), the [coast](https://bradcantrell.github.io/coastal-sediment-interface/) and the [flume](https://bradcantrell.github.io/flume-interface/) work in a web browser.

**You need** a Mac with Apple silicon and macOS 15 or later to run OpenFOAM. On an Intel Mac, Sediment opens and you can draw, but the OpenFOAM app below will not run.

## 1. Install Sediment

1. Download the Mac file from the [releases page](https://github.com/bradcantrell/sediment/releases). Choose `mac-arm64` for Apple silicon or `mac-x64` for an Intel Mac.
2. Double-click the ZIP to unpack it, then drag **Sediment** into your Applications folder.
3. Sediment is not signed with Apple yet, so the Mac will refuse to open it. Open Terminal, paste this line and press Return. You only do this once for each version.

       xattr -cr /Applications/Sediment.app

4. Open Sediment.

## 2. Install OpenFOAM

If you have [Homebrew](https://brew.sh), paste this into Terminal.

    brew install gerlero/openfoam/openfoam@2612

Without Homebrew, download OpenFOAM v2612 from the [OpenFOAM.app page](https://github.com/gerlero/openfoam-app#-install), unpack it and drag it into Applications.

Either way, open OpenFOAM once from Applications. If the Mac blocks it, go to **System Settings > Privacy & Security** and choose **Open Anyway**.

## 3. Tell Sediment where OpenFOAM is

1. In Sediment, choose **Sediment > Settings**.
2. Under **OpenFOAM, for the river and the flume**, press **find**. After a moment it should say "OpenFOAM v2612 from openfoam.com starts." It may add that the cases are checked with v2512, which is fine.
3. Press **save**.

## 4. Run a first case

1. Choose **Model > Flume**. The flume is the quicker of the two.
2. Choose **Run > Run This Case**, then **Run**.
3. The **Runs** window opens and shows how far along the case is. A flume case can take half an hour and a river case several hours. You can close Sediment while it runs, but keep the Mac on and awake.
4. When it is done, press **folder** to see the files. A flume case has no view in the page yet. A river case also has **open in page**, which shows OpenFOAM's flow beside the live one.

## If something goes wrong

- **Find says none were found.** Check that OpenFOAM is in your Applications folder, then press **choose** and pick it.
- **OpenFOAM cannot work in a folder with a space in its path.** In Settings, under **Runs**, choose a folder whose full path has no spaces.
- **A run failed.** Press **log** in Runs. The last lines usually say why.
- **You want to run a coast case.** Coast cases run with a program called XBeach, which Sediment does not run on a Mac. Run This Case offers to save the case as a ZIP, which runs on Windows or Linux.
