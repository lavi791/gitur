# gitur

Fretpath, a free guitar trainer that takes you from zero to master. It is a single
`index.html` that runs entirely in the browser: no server, no accounts, no paid APIs.

## Features

- **Today**: a daily 15-minute practice plan (warm-up, chord changes, riff, fingerstyle
  piece) picked from your weakest and least recently played exercises, with block
  timers, a streak counter and a practice calendar.
- **Learn**: 36 lessons across six levels, from first chords to arranging your own
  fingerstyle pieces.
- **Tab**: drills, riffs and licks, and fingerstyle pieces learned part by part.
  Each plays along with a count-in, loop and cursor, and remembers your best clean tempo.
- **Songs**: a searchable library of traditional, public-domain songs, plus pasting any
  chord sheet (chords-over-lyrics or ChordPro) to transpose it and find the easiest capo.
- **Detect**: finds the major and minor chords and the likely key in an MP3 or WAV,
  analysed locally in the browser.
- **Convert**: turns a chord progression into fingerpicking tab or a strumming part,
  with style presets (pop percussive, folk Travis, ballad, rock to acoustic, blues
  shuffle, classical) and an automatic capo finder.
- **Chords** and **Practice**: playable chord diagrams, a metronome, tuning tones and a
  one-minute chord-change trainer.

Progress is stored in the browser's `localStorage`, so it stays on the device you use.

## Running it

Open `index.html` in a browser. No build step is needed.

To host it free on GitHub Pages, the repository must be public (Pages on private
repositories needs a paid GitHub plan). Then go to **Settings → Pages**, choose
**Deploy from a branch**, and pick `main` with the `/ (root)` folder.
