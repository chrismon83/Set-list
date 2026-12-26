# Set list

A multitrack stem player for live music. Load a song's stems (click, guide, drums, bass and so on), mix them, and run your set.

- Import loose audio files or a zip of stems. Tracks are named, coloured and routed from their file names, and the tempo is read from the click.
- Volume, mute, solo and a delay for each stem. There is a built-in click for songs without one.
- Output: everything in stereo, click and guide left with the band right, or band on 1-2 and click and guide on 3-4 of an audio interface.
- Section markers you can jump to (next bar, end of section, right away) or loop.
- Set lists, count-in, auto-play of the next song, and fade out.
- Export the mix as a single WAV.

Keys: Space play/pause, Page Down / Page Up next/previous song (Bluetooth pedals), 1-9 sections, L loop, F fade out.

## Run it

There is no build step and nothing to install. Serve the folder and open it:

    python3 -m http.server 8000

On any HTTPS static host it can also be added to the home screen and opened offline. Songs are stored in that browser on that device; nothing is uploaded.

## Test

    node test/browser.cjs     # needs Playwright with Chromium

## How it works

`js/engine.js` schedules every stem on the audio clock in whole sample frames. `js/import.js` cuts decoded audio into 2-second 16-bit chunks in IndexedDB, so long songs with many stems do not fill the memory of a tablet.
