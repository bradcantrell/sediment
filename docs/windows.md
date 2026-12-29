# Set up Sediment on Windows

Sediment opens the river, the coast and the flume in one window. On Windows it can also run coast cases with XBeach, a separate free program from Deltares. You can draw and explore without it.

**The downloads are coming soon.** The releases page is still empty. Until they are there, the [river](https://bradcantrell.github.io/sediment-interface/), the [coast](https://bradcantrell.github.io/coastal-sediment-interface/) and the [flume](https://bradcantrell.github.io/flume-interface/) work in a web browser.

**You need** 64-bit Windows 10 or 11.

## 1. Get Sediment

1. Download the `win-x64` file from the [releases page](https://github.com/bradcantrell/sediment/releases). It is one file and nothing is installed. Keep it where you can find it, such as your Documents folder.
2. Double-click it. Sediment is not signed yet, so Windows may show a blue warning. Choose **More info**, then **Run anyway**.

## 2. Get XBeach

1. Go to the [XBeach download page](https://download.deltares.nl/xbeach) at Deltares.
2. Download `XBeach_v1.24_Halloween_win64.zip`. The ones with netcdf or mpi in the name are not needed.
3. Right-click the ZIP, choose **Extract All**, and extract it into your Documents folder. Keep all the files together.

## 3. Tell Sediment where XBeach is

1. In Sediment, choose **File > Settings**.
2. Under **XBeach, for the coast**, press **find**. After a moment it should say that XBeach starts.
3. Press **save**.

## 4. Run a first case

1. Choose **Model > Coast**.
2. Choose **Run > Run This Case**, then **Run**.
3. The **Runs** window opens and shows how far along the case is. A small case can take a few minutes, and longer storms or finer grids take longer. You can close Sediment while it runs, but keep the computer on and awake.
4. When it is done, press **open in page** to see how XBeach changed the beach, beside Sediment's own result.

## If something goes wrong

- **Find says none were found.** Press **choose** and pick `xbeach.exe` in the folder you extracted.
- **XBeach does not start.** Extract the ZIP again and keep every file in it together. XBeach needs the files beside it.
- **A run failed.** Press **log** in Runs. The last lines usually say why.
- **You want to run a river or flume case.** Sediment does not run OpenFOAM on Windows. Run This Case offers to save the case as a ZIP, which runs on a Mac or Linux.
