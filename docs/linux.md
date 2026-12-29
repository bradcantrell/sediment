# Set up Sediment on Linux

Sediment opens the river, the coast and the flume in one window. On Linux it can also run river and flume cases with OpenFOAM and coast cases with XBeach. Both are separate free programs, and you can install one, both or neither.

**The downloads are coming soon.** The releases page is still empty. Until they are there, the [river](https://bradcantrell.github.io/sediment-interface/), the [coast](https://bradcantrell.github.io/coastal-sediment-interface/) and the [flume](https://bradcantrell.github.io/flume-interface/) work in a web browser.

**You need** 64-bit Ubuntu or Debian. These steps were tried on Ubuntu, not on Debian.

## 1. Install Sediment

1. Download the `linux-amd64.deb` file from the [releases page](https://github.com/bradcantrell/sediment/releases).
2. In a terminal, go to the folder it is in and install it.

       cd ~/Downloads
       sudo apt install ./Sediment-*-linux-amd64.deb

3. Open **Sediment** from your applications.

## 2. Install OpenFOAM, for the river and the flume

On Ubuntu, follow the [OpenFOAM 14 instructions](https://openfoam.org/download/14-ubuntu/). It is a few lines to paste into a terminal. On Debian, start from the [OpenFOAM download page](https://openfoam.org/download/). OpenFOAM v2412 or later from [openfoam.com](https://www.openfoam.com/download/openfoam-installation-on-linux) works too.

## 3. Install XBeach, for the coast

There is no ready-made XBeach for Linux, so it has to be compiled. This step is for people who have compiled programs before. The [Sediment README](../README.md#runs-on-this-computer) says what worked for us. Skip it if you only want the river and the flume.

## 4. Tell Sediment where they are

1. In Sediment, choose **File > Settings**.
2. Press **find** beside each program you installed. After a moment it should say that the program starts.
3. If you want OpenFOAM to go faster, raise **cores for OpenFOAM**. Leave a core or two free for everything else.
4. Press **save**.

## 5. Run a first case

1. Choose **Model > Flume**. The flume is the quicker of the two OpenFOAM models.
2. Choose **Run > Run This Case**, then **Run**.
3. The **Runs** window opens and shows how far along the case is. A flume case can take half an hour and a river case several hours. A small coast case can take a few minutes. You can close Sediment while it runs, but keep the computer on and awake.
4. When it is done, press **folder** to see the files. A flume case has no view in the page yet. River and coast cases also have **open in page**, which shows the result beside the live model.

## If something goes wrong

- **Find says none were found.** Press **choose** and pick the folder OpenFOAM is installed in, such as `/opt/openfoam14`, or the `xbeach` program itself.
- **OpenFOAM cannot work in a folder with a space in its path.** In Settings, under **Runs**, choose a folder whose full path has no spaces.
- **A run failed.** Press **log** in Runs. The last lines usually say why.
